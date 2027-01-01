// ---- Daily caps on the AI endpoints: a durable count for each visitor and for everyone ----
// CHAT_LIMITER only brakes bursts (30 a minute per IP and endpoint), so nothing capped a day's use of the paid keys
// (NVIDIA, Groq, Tavily, LangSearch). Every request to one of the six AI endpoints counts once, after the Turnstile
// check, its CHAT_LIMITER bucket and its own checks, just before its first provider call: at most
// AI_DAILY_LIMIT_PER_CLIENT a UTC day per visitor network (the IPv4 address, or the IPv6 /64, as the Turnstile cookie
// groups them, so a /64 can't rotate addresses to get round it) and AI_DAILY_GLOBAL_LIMIT a day for everyone. A request
// over a cap gets 429 with Retry-After until midnight UTC and is not counted. The counts live in one Durable Object,
// WindUsageCap below (binding USAGE), so the caps hold across every Cloudflare location. If the counter can't be reached,
// the request is refused (503, logged as usage_cap_unavailable): the caps fail closed, like the Turnstile check.
const CAP_DEFAULTS={global:3000,perClient:400};
let capFullDay="";   // once everyone's cap is reached, this isolate refuses the rest of the day without asking again
const capLimit=(v,d)=>{const n=parseInt(v,10);return Number.isFinite(n)&&n>=1?Math.min(n,10000000):d};
// The visitor's key: a SHA-256 hash of the day and their network (raw IPs are never stored; WindUsageCap keeps a key for a
// day). The hash has no secret in it, so keys are never logged.
async function capClient(req,day){const d=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("wind:"+day+":"+tsNetwork(req)));return[...new Uint8Array(d)].slice(0,12).map(b=>b.toString(16).padStart(2,"0")).join("")}
// null when the request may go on; otherwise the answer to send (429 over a cap, 503 when the counter can't be reached)
async function dailyCap(env,req,h){
 const day=new Date().toISOString().slice(0,10),limits={global:capLimit(env.AI_DAILY_GLOBAL_LIMIT,CAP_DEFAULTS.global),perClient:capLimit(env.AI_DAILY_LIMIT_PER_CLIENT,CAP_DEFAULTS.perClient)};
 const full=()=>{const wait=Math.max(1,Math.ceil((Date.parse(day+"T00:00:00Z")+86400000-Date.now())/1000));return json({error:"Wind has reached its daily limit. Please come back tomorrow.",code:"daily_limit",retryAfter:wait},429,{...h,"Retry-After":String(wait)})};
 if(capFullDay===day)return full();
 let r;
 try{if(!env.USAGE)throw new Error("USAGE is not bound");
  const res=await env.USAGE.get(env.USAGE.idFromName("global")).fetch("https://usage-cap/count",{method:"POST",body:JSON.stringify({day,client:await capClient(req,day),...limits})});
  if(!res.ok)throw new Error("HTTP "+res.status);r=await res.json()}
 catch(e){console.error(JSON.stringify({event:"usage_cap_unavailable",message:String(e&&e.message||e).slice(0,120)}));return json({error:"Wind can't check its daily limit right now. Please try again in a minute.",code:"usage_unavailable"},503,h)}
 if(r&&r.ok===true)return null;
 if(r&&r.global>=limits.global)capFullDay=day;
 return full()}
// The Durable Object that counts (binding USAGE in wrangler.jsonc; SQLite storage, part of the Workers Free plan: past
// the free daily limits a call fails, and nothing is billed). POST {day, client, perClient, global}: when this client's
// count and everyone's are both under their caps, both go up by one ({ok: true}); otherwise nothing is counted
// ({ok: false}). It runs one request at a time around its storage calls, so two requests can't both take the last
// place. Only today's counts are kept: the first count of a new day deletes the days before it.
export class WindUsageCap{
 constructor(state){this.storage=state.storage}
 async fetch(request){
  let b=null;try{b=await request.json()}catch{}
  if(!b||!/^\d{4}-\d{2}-\d{2}$/.test(b.day)||!/^[0-9a-f]{24}$/.test(b.client)||!(b.perClient>=1)||!(b.global>=1))return new Response("bad request",{status:400});
  const all=b.day+"|global",one=b.day+"|"+b.client,got=await this.storage.get([all,one]),used={global:got.get(all)||0,client:got.get(one)||0};
  if(used.global>=b.global||used.client>=b.perClient)return Response.json({ok:false,...used});
  await this.storage.put({[all]:used.global+1,[one]:used.client+1});
  if(used.global===0){const old=[...(await this.storage.list({end:b.day})).keys()];for(let i=0;i<old.length;i+=128)await this.storage.delete(old.slice(i,i+128))}
  return Response.json({ok:true,global:used.global+1,client:used.client+1})}}

export class UsageCap extends WindUsageCap{}
