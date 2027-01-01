// Daily caps on the AI endpoints (src/worker/usage.js): the real WindUsageCap Durable Object on an in-memory storage,
// behind a fake USAGE binding. Like the guard test, it runs the built worker.js under plain Node (no Miniflare), so it
// also runs where workerd can't start. Siteverify always passes here; every provider answers 502, and nothing reaches
// the network.

import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assemble } from "../build.mjs";

const HOST = "wind.test";
const ORIGIN = `https://${HOST}`;
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
// A valid request for each of the six AI endpoints.
const VALID = {
  "/api/chat": { message: "hi" },
  "/api/followups": { q: "hi", a: "hello" },
  "/api/wisp/talk": { message: "hi" },
  "/api/wisp/face": { message: "hi" },
  "/api/chess/face": { fen: START, event: "start" },
  "/api/chess/talk": { fen: START, event: "start" },
};
const realFetch = globalThis.fetch, realError = console.error, realLog = console.log;

let dir, file, calls = [], logs = [];
before(() => {
  // The Worker as built, minus the chess engine's binary import (Node can't import .bin; no test here needs it).
  const code = assemble()["worker.js"].toString("utf8").replace(/^import SF_WASM from .*$/m, "const SF_WASM = new Uint8Array(0);");
  assert.match(code, /^export class WindUsageCap\{/m, "the built worker.js exports the WindUsageCap class");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wind-cap-"));
  file = path.join(dir, "worker.mjs");
  fs.writeFileSync(file, code);
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return String(url) === SITEVERIFY ? Response.json({ success: true, hostname: HOST }) : new Response("no providers in tests", { status: 502 });
  };
  console.error = (...a) => logs.push(a.join(" "));
  console.log = () => {};
});
after(() => { globalThis.fetch = realFetch; console.error = realError; console.log = realLog; fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { calls = []; logs = []; });

// A fresh copy of the module for each test, so the isolate's "everyone's cap is reached" memo starts empty.
let copies = 0;
const load = async () => import(pathToFileURL(file).href + "?copy=" + ++copies);

function memoryStorage() {
  const m = new Map();
  return {
    data: m,
    async get(keys) { return new Map(keys.filter((k) => m.has(k)).map((k) => [k, m.get(k)])); },
    async put(entries) { for (const [k, v] of Object.entries(entries)) m.set(k, v); },
    async list({ end } = {}) { return new Map([...m].filter(([k]) => end === undefined || k < end).sort()); },
    async delete(keys) { let n = 0; for (const k of keys) if (m.delete(k)) n++; return n; },
  };
}
function usageBinding(WindUsageCap) {
  const storage = memoryStorage(), object = new WindUsageCap({ storage });
  const binding = { asked: 0, data: storage.data, idFromName: (n) => n, get: () => ({ fetch: (url, init) => { binding.asked++; return object.fetch(new Request(url, init)); } }) };
  return binding;
}
async function setup(extra = {}) {
  const mod = await load();
  const env = {
    NVIDIA_API_KEY: "test", NVIDIA_FACE_KEY: "test", NVIDIA_TALK_KEY: "test", GROQ_API_KEY: "test", LANGSEARCH_API_KEY: "test", TAVILY_API_KEY: "test",
    TURNSTILE_SITE_KEY: "0x4AAAAAAAtest-sitekey", TURNSTILE_SECRET_KEY: "0x4AAAAAAAtest-secret-not-real", TURNSTILE_HOSTNAMES: HOST,
    CHAT_LIMITER: { async limit() { return { success: true }; } },
    USAGE: usageBinding(mod.WindUsageCap),
    ...extra,
  };
  const call = (p, body, { ip = "203.0.113.9", cookie } = {}) => mod.default.fetch(new Request(ORIGIN + p, {
    method: "POST",
    headers: { Origin: ORIGIN, "CF-Connecting-IP": ip, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  }), env, { waitUntil() {} });
  const session = async (ip = "203.0.113.9") => {
    const r = await call("/api/session", { token: "token-from-the-widget" }, { ip });
    assert.equal(r.status, 200, "session started");
    return (r.headers.get("set-cookie") || "").split(";")[0];
  };
  return { mod, env, call, session };
}
const providerCalls = () => calls.filter((u) => u !== SITEVERIFY);
const secondsToUtcMidnight = () => {
  const n = new Date();
  return Math.ceil((Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1) - n.getTime()) / 1000);
};
async function assertCapped(r, what) {
  assert.equal(r.status, 429, what);
  const j = await r.json();
  assert.equal(j.code, "daily_limit", what);
  const retry = Number(r.headers.get("retry-after"));
  assert.ok(Math.abs(retry - secondsToUtcMidnight()) <= 5, `${what}: Retry-After ${retry} points to midnight UTC`);
}

test("every AI endpoint counts once, after its own checks, and answers 429 at the per-visitor cap without calling a provider", async () => {
  const { env, call, session } = await setup({ AI_DAILY_LIMIT_PER_CLIENT: "6" });
  const cookie = await session();
  for (const [p, body] of Object.entries(VALID)) {
    calls = [];
    const r = await call(p, body, { cookie });
    assert.notEqual(r.status, 429, `${p} is within the cap`);
    assert.ok(providerCalls().length > 0, `${p} went on to a provider`);
  }
  assert.equal([...env.USAGE.data].find(([k]) => k.endsWith("|global"))[1], 6, "six requests counted");
  for (const [p, body] of Object.entries(VALID)) {
    calls = [];
    await assertCapped(await call(p, body, { cookie }), p);
    assert.deepEqual(providerCalls(), [], `${p}: no provider call over the cap`);
  }
  assert.equal([...env.USAGE.data].find(([k]) => k.endsWith("|global"))[1], 6, "requests over the cap aren't counted");
});

test("requests refused by the Turnstile check, CHAT_LIMITER or an endpoint's own checks aren't counted", async () => {
  const { env, call, session } = await setup();
  for (const p of Object.keys(VALID)) assert.equal((await call(p, VALID[p])).status, 403, `${p} without a session`);
  const cookie = await session();
  for (const p of Object.keys(VALID)) assert.equal((await call(p, { nonsense: true }, { cookie })).status, 400, `${p} with invalid data`);
  // CHAT_LIMITER refuses every AI endpoint here, but lets the session start (its own "session" bucket).
  const busy = await setup({ CHAT_LIMITER: { async limit({ key }) { return { success: key.startsWith("session:") }; } } });
  const c2 = await busy.session();
  for (const p of Object.keys(VALID)) assert.equal((await busy.call(p, VALID[p], { cookie: c2 })).status, 429, `${p} over CHAT_LIMITER`);
  assert.equal(env.USAGE.asked + busy.env.USAGE.asked, 0, "the counter was never asked");
  assert.deepEqual(providerCalls(), [], "nothing reached a provider");
});

test("the global cap holds across visitors, and the isolate then stops asking the counter", async () => {
  const { env, call, session } = await setup({ AI_DAILY_GLOBAL_LIMIT: "3" });
  const ips = ["198.51.100.1", "198.51.100.2", "198.51.100.3", "198.51.100.4"];
  for (const ip of ips.slice(0, 3)) assert.notEqual((await call("/api/followups", VALID["/api/followups"], { ip, cookie: await session(ip) })).status, 429, ip);
  const late = await session(ips[3]);
  calls = [];
  await assertCapped(await call("/api/followups", VALID["/api/followups"], { ip: ips[3], cookie: late }), "a fourth visitor");
  assert.deepEqual(providerCalls(), []);
  assert.equal(env.USAGE.data.size, 4, "everyone plus the three visitors who got through; the refused one isn't stored");
  const asked = env.USAGE.asked;
  await assertCapped(await call("/api/chat", VALID["/api/chat"], { ip: ips[3], cookie: late }), "again");
  assert.equal(env.USAGE.asked, asked, "refused without asking the counter again");
});

test("visitors are counted by network: addresses in one IPv6 /64 share the cap", async () => {
  const { call, session } = await setup({ AI_DAILY_LIMIT_PER_CLIENT: "2" });
  const a = "2001:db8:1:2::1", b = "2001:db8:1:2:ffff::9", other = "2001:db8:1:3::1";
  const cookie = await session(a);
  assert.notEqual((await call("/api/followups", VALID["/api/followups"], { ip: a, cookie })).status, 429);
  assert.notEqual((await call("/api/followups", VALID["/api/followups"], { ip: b, cookie })).status, 429, "same /64, same session");
  await assertCapped(await call("/api/followups", VALID["/api/followups"], { ip: b, cookie }), "a new address in the same /64");
  assert.notEqual((await call("/api/followups", VALID["/api/followups"], { ip: other, cookie: await session(other) })).status, 429, "another /64 has its own cap");
});

test("if the counter can't be reached, AI requests are refused (503) before any provider, and the error is logged", async () => {
  const throwing = { idFromName: (n) => n, get: () => ({ fetch: async () => { throw new Error("Durable Object reset"); } }) };
  const failing = { idFromName: (n) => n, get: () => ({ fetch: async () => new Response("error", { status: 500 }) }) };
  for (const [what, USAGE] of [["not bound", undefined], ["throws", throwing], ["answers 500", failing]]) {
    const { call, session } = await setup({ USAGE });
    const cookie = await session();
    for (const [p, body] of Object.entries(VALID)) {
      calls = []; logs = [];
      const r = await call(p, body, { cookie });
      assert.equal(r.status, 503, `${what}: ${p}`);
      assert.equal((await r.json()).code, "usage_unavailable");
      assert.deepEqual(providerCalls(), [], `${what}: ${p} reached no provider`);
      assert.ok(logs.some((l) => l.includes('"event":"usage_cap_unavailable"')), `${what}: logged as usage_cap_unavailable`);
    }
  }
});

test("WindUsageCap keeps only today's counts and refuses malformed requests", async () => {
  const { mod } = await setup();
  const storage = memoryStorage(), cap = new mod.WindUsageCap({ storage });
  const ask = (body) => cap.fetch(new Request("https://usage-cap/count", { method: "POST", body: JSON.stringify(body) }));
  const a = "a".repeat(24), b = "b".repeat(24);
  await ask({ day: "2026-11-28", client: a, perClient: 5, global: 5 });
  await ask({ day: "2026-11-28", client: b, perClient: 5, global: 5 });
  assert.equal(storage.data.size, 3);
  assert.deepEqual(await (await ask({ day: "2026-11-29", client: a, perClient: 5, global: 5 })).json(), { ok: true, global: 1, client: 1 });
  assert.deepEqual([...storage.data.keys()].sort(), [`2026-11-29|${a}`, "2026-11-29|global"], "the first count of a day deletes the days before");
  for (const bad of [{}, { day: "today", client: a, perClient: 1, global: 1 }, { day: "2026-11-29", client: "not-hex", perClient: 1, global: 1 }, { day: "2026-11-29", client: a, perClient: 0, global: 1 }]) {
    assert.equal((await ask(bad)).status, 400, JSON.stringify(bad));
  }
});
