// Guard test: nothing that can reach a paid AI or search provider (NVIDIA, Groq, Tavily, LangSearch, any other later)
// answers without a Turnstile session. It fails when
//   - a route under /api/ answers a request that has no session, unless the route is on OPEN_API_ROUTES in
//     src/worker/turnstile.js (the short, commented list of exceptions);
//   - the fetch handler in src/worker/api.js can do anything before the Turnstile check other than serve the page, its
//     files and those open routes, or dispatches a route outside /api/ (which the check doesn't cover);
//   - the Turnstile code fetches anything but Siteverify.
// If it fails for code you added: put the new endpoint under /api/ and after the check in the fetch handler. Don't
// weaken this test or add a provider-calling route to OPEN_API_ROUTES.
// It runs the built worker.js under plain Node (no Miniflare), so it also runs where workerd can't start.

import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assemble } from "../build.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "src");
const HOST = "wind.test";
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];
// Every endpoint that reaches NVIDIA, Groq, Tavily, LangSearch or any other paid provider. Add each new one here; the
// check already covers it, and this list makes sure nobody adds one without looking at this file.
const AI_ROUTES = ["/api/chat", "/api/followups", "/api/wisp/talk", "/api/wisp/face", "/api/chess/face", "/api/chess/talk"];
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (code) => code.replace(/^\s*\/\/.*$/gm, "");
const realFetch = globalThis.fetch;

// OPEN_API_ROUTES, read from its source so the test and the Worker can't disagree.
function openRoutes() {
  const src = read("worker/turnstile.js");
  const m = /const OPEN_API_ROUTES=new Set\(\[([\s\S]*?)\]\);/.exec(src);
  assert.ok(m, "src/worker/turnstile.js defines OPEN_API_ROUTES");
  return { list: m[1], routes: new Set([...m[1].matchAll(/"([A-Z]+ \/api\/[^"]*)"/g)].map((x) => x[1])) };
}

let dir, worker, calls = [], limiterKeys = [];
async function mockFetch(url) {
  calls.push(String(url));
  if (String(url) === SITEVERIFY) return Response.json({ success: true, hostname: HOST });
  return new Response("no provider calls in tests", { status: 502 });
}
before(async () => {
  // The Worker as built, minus the chess engine's binary import (Node can't import .bin; no test here needs it).
  let code = assemble()["worker.js"].toString("utf8");
  assert.match(code, /^import SF_WASM from "\.\/stockfish-19-lite-single\.bin";$/m);
  code = code.replace(/^import SF_WASM from .*$/m, "const SF_WASM = new Uint8Array(0);");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wind-guard-"));
  fs.writeFileSync(path.join(dir, "worker.mjs"), code);
  globalThis.fetch = mockFetch;
  worker = (await import(pathToFileURL(path.join(dir, "worker.mjs")).href)).default;
});
after(() => { globalThis.fetch = realFetch; fs.rmSync(dir, { recursive: true, force: true }); });

const env = {
  NVIDIA_API_KEY: "test", NVIDIA_FACE_KEY: "test", NVIDIA_TALK_KEY: "test", GROQ_API_KEY: "test", LANGSEARCH_API_KEY: "test", TAVILY_API_KEY: "test",
  TURNSTILE_SITE_KEY: "0x4AAAAAAAtest-sitekey", TURNSTILE_SECRET_KEY: "0x4AAAAAAAtest-secret-not-real", TURNSTILE_HOSTNAMES: HOST,
  CHAT_LIMITER: { async limit({ key }) { limiterKeys.push(key); return { success: true }; } },
};
const call = (p, method, body, e = env) =>
  worker.fetch(new Request(`https://${HOST}${p}`, {
    method,
    headers: { Origin: `https://${HOST}`, "CF-Connecting-IP": "203.0.113.9", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), e, { waitUntil() {} });

test("the guard lists every AI endpoint the fetch handler dispatches after the check", () => {
  const api = read("worker/api.js");
  const afterGate = api.slice(api.indexOf("const no=await tsRequire(req,env)"));
  const dispatched = [...new Set([...afterGate.matchAll(/pathname[!=]=="(\/api\/[^"]+)"/g)].map((m) => m[1]))];
  assert.deepEqual(dispatched.sort(), [...AI_ROUTES].sort(), "a new AI endpoint must be added to AI_ROUTES in this test");
});

test("every /api/ route answers 403 without a Turnstile session, unless it is on OPEN_API_ROUTES", async () => {
  const { routes: open } = openRoutes();
  const paths = new Set(["/api/", "/api/new-feature", "/api/chat/", "/api/CHAT", "/api/chat/extra", "/api/wisp/new", "/api/chess/new", ...AI_ROUTES]);
  // "/api/..." paths and "METHOD /api/..." routes named anywhere in the Worker's source
  for (const f of ["worker/shell.js", "worker/turnstile.js", "worker/api.js"]) {
    for (const m of read(f).matchAll(/"(?:(?:GET|HEAD|POST|PUT|PATCH|DELETE) )?(\/api\/[A-Za-z0-9/_.-]*)"/g)) paths.add(m[1]);
  }
  for (const r of open) paths.add(r.split(" ")[1]);
  calls = []; limiterKeys = [];
  let checked = 0;
  for (const p of paths) {
    for (const method of METHODS) {
      if (open.has(`${method} ${p}`)) continue;
      const body = method === "GET" || method === "HEAD" ? undefined : { message: "hi", q: "hi", a: "hello", token: "t" };
      const res = await call(p, method, body);
      assert.equal(res.status, 403, `${method} ${p} must need a session`);
      if (method !== "HEAD") assert.equal((await res.json()).code, "verification_required", `${method} ${p}`);
      checked++;
    }
  }
  assert.ok(checked > 50, `checked ${checked} route and method pairs`);
  assert.deepEqual(calls, [], "no request without a session reached a provider, Siteverify or anything else");
  assert.deepEqual(limiterKeys, [], "no request without a session was counted against CHAT_LIMITER");
});

test("the open routes never reach a provider", async () => {
  calls = [];
  for (const r of openRoutes().routes) {
    const [method, p] = r.split(" ");
    const res = await call(p, method, method === "POST" ? { token: "t" } : undefined);
    assert.ok(res.status < 500, `${r} answers`);
  }
  assert.ok(calls.every((url) => url === SITEVERIFY), `open routes may only call Siteverify: ${calls}`);
});

test("if Siteverify can't be reached, no session is issued and no endpoint opens (fail closed)", async () => {
  calls = [];
  globalThis.fetch = async (url) => { calls.push(String(url)); throw new TypeError("network down"); };
  try {
    const s = await call("/api/session", "POST", { token: "XXXX.DUMMY.TOKEN.XXXX" });
    assert.equal(s.status, 503);
    assert.equal((await s.json()).code, "verification_unavailable");
    assert.equal(s.headers.get("set-cookie"), null);
    for (const p of AI_ROUTES) assert.equal((await call(p, "POST", { message: "hi" })).status, 403, p);
  } finally {
    globalThis.fetch = mockFetch;
  }
  assert.deepEqual(calls, [SITEVERIFY], "only the one Siteverify attempt; nothing reached a provider");
});

// Against the real Siteverify, with Cloudflare's public test secrets. CI sets TURNSTILE_LIVE_SITEVERIFY=1.
test("live Siteverify with Cloudflare's test secrets: pass, fail, spent token, and never the live hostname", { skip: process.env.TURNSTILE_LIVE_SITEVERIFY !== "1" && "set TURNSTILE_LIVE_SITEVERIFY=1 (CI does) to run" }, async () => {
  const live = async (secret, hostnames) => {
    globalThis.fetch = realFetch;
    try {
      for (let attempt = 1; ; attempt++) {
        const res = await call("/api/session", "POST", { token: "XXXX.DUMMY.TOKEN.XXXX" }, { ...env, TURNSTILE_SECRET_KEY: secret, TURNSTILE_HOSTNAMES: hostnames });
        if (res.status !== 503 || attempt === 3) return res;   // 503: Siteverify unreachable; try again
        await new Promise((r) => setTimeout(r, 2000));
      }
    } finally {
      globalThis.fetch = mockFetch;
    }
  };
  assert.equal((await live("1x0000000000000000000000000000000AA", "example.com")).status, 200, "1x...AA always passes");
  const fail = await live("2x0000000000000000000000000000000AA", "example.com");
  assert.equal(fail.status, 403, "2x...AA always fails");
  assert.equal((await fail.json()).code, "verification_failed");
  assert.equal((await live("3x0000000000000000000000000000000AA", "example.com")).status, 403, "3x...AA: token already spent");
  assert.equal((await live("1x0000000000000000000000000000000AA", HOST)).status, 403, "a test key never passes for the live hostname");
});

test("OPEN_API_ROUTES is short, commented, and exactly what the fetch handler serves before the check", () => {
  const { list, routes } = openRoutes();
  assert.ok(routes.size >= 1 && routes.size <= 6, "keep the exceptions few");
  for (const r of routes) assert.match(list, new RegExp(`"${r}",?\\s*//\\s*\\S`), `${r} needs a comment saying why it is open`);

  const api = read("worker/api.js");
  const start = api.indexOf("export default{async fetch(req,env,ctx){");
  const gate = api.indexOf("const no=await tsRequire(req,env)", start);
  assert.ok(start >= 0 && gate > start, "the fetch handler runs the Turnstile check");
  const head = "export default{async fetch(req,env,ctx){";
  const beforeGate = stripComments(api.slice(start + head.length, gate)), afterGate = api.slice(gate);

  const served = [...beforeGate.matchAll(/route==="([A-Z]+ \/api\/[^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(served)].sort(), [...routes].sort(), "API routes served before the check = OPEN_API_ROUTES");
  assert.ok(!/pathname==="\/api\//.test(beforeGate), "API routes before the check must use the open list");
  assert.ok(!/(?<![.\w$])fetch\s*\(/.test(beforeGate), "nothing before the check may fetch");
  const allowed = new Set(["if", "catch", "URL", "page", "manifestFor", "asset", "cors", "json", "Response", "sessionApi"]);
  const unexpected = [...new Set([...beforeGate.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)].map((m) => m[1]))].filter((c) => !allowed.has(c));
  assert.deepEqual(unexpected, [], "the fetch handler calls something new before the Turnstile check; move it after the check");

  // The check only covers /api/: every route the handler dispatches must be under /api/ (or be the page itself).
  const paths = [...api.slice(start).matchAll(/pathname==="([^"]+)"/g)].map((m) => m[1]);
  const outside = paths.filter((p) => !p.startsWith("/api/") && p !== "/" && p !== "/manifest.webmanifest");
  assert.deepEqual(outside, [], "endpoints outside /api/ are not covered by the Turnstile check");
  assert.ok(/if\(u\.pathname\.startsWith\("\/api\/"\)\)\{const no=await tsRequire\(req,env\)/.test(api), "the check covers all of /api/");
  assert.ok(afterGate.includes('"/api/chat"'), "the AI routes come after the check");
});

test("the Turnstile code only ever calls Siteverify", () => {
  const ts = read("worker/turnstile.js");
  const targets = [...ts.matchAll(/(?<![.\w$])fetch\(\s*([^,)]+)/g)].map((m) => m[1].trim());
  assert.deepEqual([...new Set(targets)], ["TS_SITEVERIFY"]);
});
