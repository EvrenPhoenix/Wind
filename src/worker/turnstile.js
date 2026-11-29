// ---- Bot check for the AI endpoints: Cloudflare Turnstile (Managed mode; most visitors see nothing) ----
// The page gets a session from /api/session. GET says whether the visitor has one and gives the public sitekey. POST
// {token} checks a Turnstile token with Siteverify (the secret, the token and CF-Connecting-IP; then success and the
// hostname: there is one widget per hostname, so the sitekey and hostname tie a token to this site) and sets a signed,
// HttpOnly, SameSite=Strict cookie that lasts TS_SECONDS.
// This is the one shared check. The fetch handler in api.js runs tsRequire for every /api/ request that isn't on
// OPEN_API_ROUTES, before any route, CHAT_LIMITER bucket or provider call, so a refused request costs nothing and never
// reaches NVIDIA, Groq, Tavily or LangSearch, and an endpoint added later is protected by default.
// The cookie holds its expiry and an HMAC (key derived from TURNSTILE_SECRET_KEY) over that expiry, this hostname and
// the visitor's network (the IPv4 address, or the IPv6 /64): it can't be forged, and one solved challenge can't be
// shared across many networks.
// Fail closed: if Siteverify can't be reached or reports an error on its side, or TURNSTILE_SITE_KEY,
// TURNSTILE_SECRET_KEY or TURNSTILE_HOSTNAMES is missing, no session is issued and protected routes answer 503. There is
// no bypass flag or development skip.
// The only /api/ routes that answer without a session. Each entry is a deliberate exception: never add a route that
// calls NVIDIA, Groq, Tavily, LangSearch or any other paid AI or search provider. test/turnstile-guard.test.mjs checks
// that this list is exactly what the fetch handler serves before the check.
const OPEN_API_ROUTES=new Set([
 "GET /api/health",    // uptime check; older open pages also read providers and active from it
 "GET /api/session",   // the public sitekey and whether this visitor has a session
 "POST /api/session",  // exchanges a Turnstile token for a session, after Siteverify accepts it
]);
const TS_SITEVERIFY="https://challenges.cloudflare.com/turnstile/v0/siteverify",TS_COOKIE="__Host-wind-ai",TS_SECONDS=3600,TS_MAX_TOKEN=2048;
const TS_MSG={required:"Wind needs a quick security check first. Please try again.",failed:"The quick security check didn't go through. Please try again.",unavailable:"Wind's security check isn't available right now. Please try again in a minute."};
const tsRefusal=kind=>({status:kind==="unavailable"?503:403,body:{error:TS_MSG[kind],code:"verification_"+kind}});
function tsConfig(env){return{siteKey:String(env.TURNSTILE_SITE_KEY||"").trim(),secret:String(env.TURNSTILE_SECRET_KEY||"").trim(),hostnames:String(env.TURNSTILE_HOSTNAMES||"").split(",").map(x=>x.trim().toLowerCase()).filter(Boolean)}}
const tsReady=t=>!!(t.siteKey&&t.secret&&t.hostnames.length);
function tsLog(level,event,detail){console[level](JSON.stringify({event,...(detail||{})}))}   // never the token, the secret or an IP
// the visitor's network: the IPv4 address, or the first 64 bits of an IPv6 address
function tsNetwork(req){const ip=String(req.headers.get("CF-Connecting-IP")||"").trim().toLowerCase();if(!ip.includes(":"))return ip||"unknown";
 const halves=ip.split("::"),left=halves[0]?halves[0].split(":"):[],right=halves.length>1&&halves[1]?halves[1].split(":"):[];
 const groups=halves.length>1?[...left,...Array(Math.max(0,8-left.length-right.length)).fill("0"),...right]:left;
 return groups.slice(0,4).map(g=>(parseInt(g,16)||0).toString(16)).join(":")+"::/64"}
const TS_ENC=new TextEncoder();let TS_KEY=null;
function tsKey(secret){if(!TS_KEY||TS_KEY.secret!==secret)TS_KEY={secret,key:(async()=>{
  const base=await crypto.subtle.importKey("raw",TS_ENC.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const derived=await crypto.subtle.sign("HMAC",base,TS_ENC.encode("wind ai session v1"));
  return crypto.subtle.importKey("raw",derived,{name:"HMAC",hash:"SHA-256"},false,["sign","verify"])})()};
 return TS_KEY.key}
const tsSigned=(exp,host,net)=>TS_ENC.encode("v1|"+host+"|"+net+"|"+exp);
const tsB64=buf=>btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const tsUnB64=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
async function tsSign(secret,host,net,exp){return exp+"."+tsB64(await crypto.subtle.sign("HMAC",await tsKey(secret),tsSigned(exp,host,net)))}
function tsCookie(req){for(const part of String(req.headers.get("Cookie")||"").split(";")){const i=part.indexOf("=");if(i>0&&part.slice(0,i).trim()===TS_COOKIE)return part.slice(i+1).trim()}return""}
// when the request's session ends (seconds since the epoch), or 0 when it has no valid session
async function tsExpiry(req,t,now=Date.now()){if(!t.secret)return 0;const m=/^(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(tsCookie(req));if(!m)return 0;
 const exp=Number(m[1]),s=Math.floor(now/1000);if(exp<=s||exp>s+TS_SECONDS)return 0;
 try{return await crypto.subtle.verify("HMAC",await tsKey(t.secret),tsUnB64(m[2]),tsSigned(exp,new URL(req.url).hostname,tsNetwork(req)))?exp:0}catch(e){return 0}}
// the shared check, for every /api/ request not on OPEN_API_ROUTES: null when the request may go on, otherwise the
// refusal to send
async function tsRequire(req,env){const t=tsConfig(env);if(!tsReady(t)){tsLog("error","turnstile_not_configured");return tsRefusal("unavailable")}
 return await tsExpiry(req,t)?null:tsRefusal("required")}
// GET and POST /api/session (both on OPEN_API_ROUTES; other methods get the check like any route)
async function sessionApi(req,env,h){const t=tsConfig(env),no=kind=>{const r=tsRefusal(kind);return json(r.body,r.status,h)};
 if(req.method==="GET"){const exp=await tsExpiry(req,t);return json({siteKey:t.siteKey||null,active:exp>0,expiresAt:exp||null},200,h)}
 // its own CHAT_LIMITER bucket, so a flood of bad tokens can't reach Siteverify unchecked and never uses a chat bucket
 if(await botLimited(env,req,"session"))return json({error:"Too many checks. Try again in a few seconds.",code:"busy",retryAfter:15},429,{...h,"Retry-After":"15"});
 if(!tsReady(t)){tsLog("error","turnstile_not_configured");return no("unavailable")}
 let b;try{b=await read(req,4096)}catch(e){return json({error:e.message==="LARGE"?"Request too large":"Invalid JSON body"},e.message==="LARGE"?413:400,h)}
 const token=b&&typeof b==="object"?b.token:undefined;
 if(typeof token!=="string"||!token||token.length>TS_MAX_TOKEN)return no("failed");
 const form=new URLSearchParams({secret:t.secret,response:token}),ip=req.headers.get("CF-Connecting-IP");if(ip)form.set("remoteip",ip);
 let r;try{const res=await fetch(TS_SITEVERIFY,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:form,signal:AbortSignal.timeout(10000)});if(!res.ok)throw new Error("HTTP "+res.status);r=await res.json()}
 catch(e){tsLog("error","turnstile_siteverify_unreachable",{reason:String(e&&e.message||e).slice(0,80)});return no("unavailable")}
 const codes=Array.isArray(r&&r["error-codes"])?r["error-codes"].map(String).slice(0,5):[];
 if(codes.some(c=>c==="internal-error"||c.includes("input-secret"))){tsLog("error","turnstile_siteverify_error",{codes});return no("unavailable")}
 const host=r&&typeof r.hostname==="string"?r.hostname.toLowerCase():"",hostOk=t.hostnames.includes(host);
 if(!r||r.success!==true||!hostOk){tsLog("warn","turnstile_rejected",{codes,...(hostOk?{}:{hostname:host.slice(0,100)})});return no("failed")}
 const exp=Math.floor(Date.now()/1000)+TS_SECONDS,value=await tsSign(t.secret,new URL(req.url).hostname,tsNetwork(req),exp);
 return json({ok:true,expiresAt:exp},200,{...h,"Set-Cookie":TS_COOKIE+"="+value+"; Max-Age="+TS_SECONDS+"; Path=/; Secure; HttpOnly; SameSite=Strict"})}
