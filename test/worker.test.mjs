// The Worker, built from src/ and run locally with Miniflare: it must serve the page and its files, and answer the
// API's checks the way the live Worker does. No request here reaches an AI provider or Turnstile: every outbound fetch
// goes to `outbound` below, which plays Siteverify and refuses everything else.

import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { webcrypto as crypto, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";
import { build } from "../build.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, "..", "src");
const HOST = "wind.test";
const ORIGIN = `https://${HOST}`;
const IP = "203.0.113.7";
const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const AI_PATHS = ["/api/chat", "/api/followups", "/api/wisp/talk", "/api/wisp/face", "/api/chess/face", "/api/chess/talk"];

// The Turnstile settings (the secret here is a made-up one; real secrets are never in tests).
const TURNSTILE = { TURNSTILE_SITE_KEY: "0x4AAAAAAAtest-sitekey", TURNSTILE_SECRET_KEY: "0x4AAAAAAAtest-secret-not-real", TURNSTILE_HOSTNAMES: HOST };

// What Siteverify answers: an object (sent as JSON), a Response, or a function (may throw, like a network failure).
let verify;
const outboundCalls = [];
async function outbound(request) {
  const body = await request.text();
  outboundCalls.push({ url: request.url, body });
  if (request.url === SITEVERIFY) {
    if (typeof verify === "function") return verify();
    if (verify instanceof Response) return verify.clone();
    return Response.json(verify);
  }
  return new Response("no network in tests", { status: 502 });
}
const siteverifyCalls = () => outboundCalls.filter((c) => c.url === SITEVERIFY);

let logs = "";
let dist, modules, bare, keyed, limited, unset, dummy, capped;
const NAME = "assistant-api";
// Miniflare 5 (the build stable wrangler 4.169.1 ships with): each Worker is { config, dev }. `config` mirrors the live
// Worker (its modules, the compatibility date in wrangler.jsonc, and env: the text vars, the USAGE Durable Object and,
// where a test adds it, CHAT_LIMITER); `dev` holds the test-only outbound fetch.
const worker = (vars, env = {}) => new Miniflare({
  enableDevRegistry: false, // a self-contained instance, not shared with other local Miniflare or wrangler processes
  handleStructuredLogs({ message }) { logs += message + "\n"; },
  workers: [{
    config: {
      name: NAME,
      compatibilityDate: "2026-11-19",
      manifest: {
        mainModule: "worker.js",
        modulesRoot: dist,
        modules: {
          "worker.js": { type: "esm", contents: modules["worker.js"].toString("utf8") },
          "stockfish-19-lite-single.bin": { type: "data", contents: modules["stockfish-19-lite-single.bin"] },
        },
      },
      env: {
        ...Object.fromEntries(Object.entries(vars).map(([k, value]) => [k, { type: "text", value }])),
        // The daily caps' counter, as on the live Worker (src/worker/usage.js; SQLite storage).
        USAGE: { type: "durable-object", worker: NAME, exportName: "UsageCap" },
        ...env,
      },
      exports: { UsageCap: { type: "durable-object", storage: "sqlite" } },
    },
    dev: { outboundService: { type: "fetcher", handler: outbound } },
  }],
});

before(async () => {
  ({ dist, files: modules } = build());
  bare = worker({ ...TURNSTILE });
  keyed = worker({ ...TURNSTILE, NVIDIA_API_KEY: "test-key-not-real" });
  // A tiny CHAT_LIMITER (2 a minute per bucket) to show that refused requests are never counted.
  limited = worker({ ...TURNSTILE, NVIDIA_API_KEY: "test-key-not-real" }, { CHAT_LIMITER: { type: "rate-limit", namespace: "1", simple: { limit: 2, period: 60 } } });
  unset = worker({ NVIDIA_API_KEY: "test-key-not-real" });
  dummy = worker({ TURNSTILE_SITE_KEY: "1x00000000000000000000AA", TURNSTILE_SECRET_KEY: "1x0000000000000000000000000000000AA", TURNSTILE_HOSTNAMES: "example.com" });
  // A daily cap of 1 per visitor, to show UsageCap counting in the Workers runtime.
  capped = worker({ ...TURNSTILE, NVIDIA_API_KEY: "test-key-not-real", AI_DAILY_LIMIT_PER_CLIENT: "1" });
  await Promise.all([bare.ready, keyed.ready, limited.ready, unset.ready, dummy.ready, capped.ready]);
});
after(async () => { await Promise.all([bare, keyed, limited, unset, dummy, capped].map((mf) => mf?.dispose())); });
beforeEach(() => { verify = { success: true, hostname: HOST }; outboundCalls.length = 0; });

const get = (mf, p, init) => mf.dispatchFetch(ORIGIN + p, init);
const postJson = (mf, p, body, headers = {}) =>
  get(mf, p, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": IP, ...headers }, body: JSON.stringify(body) });
const cookieOf = (r) => (r.headers.get("set-cookie") || "").split(";")[0];
async function session(mf, headers = {}) {
  const r = await postJson(mf, "/api/session", { token: "token-from-the-widget" }, headers);
  assert.equal(r.status, 200, "session started");
  return cookieOf(r);
}

// The cookie format, as worker/turnstile.js makes it: "<expiry>.<base64url HMAC>", keyed from the Turnstile secret.
async function signCookie({ secret = TURNSTILE.TURNSTILE_SECRET_KEY, host = HOST, net = IP, exp }) {
  const enc = new TextEncoder(), algo = { name: "HMAC", hash: "SHA-256" };
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), algo, false, ["sign"]);
  const key = await crypto.subtle.importKey("raw", await crypto.subtle.sign("HMAC", base, enc.encode("wind ai session v1")), algo, false, ["sign"]);
  const mac = Buffer.from(await crypto.subtle.sign("HMAC", key, enc.encode(`v1|${host}|${net}|${exp}`))).toString("base64url");
  return `__Host-wind-ai=${exp}.${mac}`;
}

test("serves the chat page with this origin filled in", async () => {
  const r = await get(bare, "/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  const html = await r.text();
  assert.match(html, /<title>Wind — Personal AI<\/title>/);
  assert.ok(!html.includes("__ORIGIN__"), "origin placeholder left in the page");
  // The page names its own address in meta tags (og:url, og:image, twitter:image): compare parsed origins.
  const pageOrigins = [...html.matchAll(/<meta [^>]*content="(https?:\/\/[^"]+)"/g)].map((m) => new URL(m[1]).origin);
  assert.ok(pageOrigins.some((origin) => origin === ORIGIN), "origin not filled in");
  const again = await get(bare, "/", { headers: { "If-None-Match": r.headers.get("etag") } });
  assert.equal(again.status, 304);
});

test("the page's CSP lets Turnstile load, and allows only the page's own inline scripts, by hash", async () => {
  const r = await get(bare, "/");
  const csp = r.headers.get("content-security-policy");
  const scriptSrc = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src "));
  assert.ok(!scriptSrc.includes("'unsafe-inline'"), "no 'unsafe-inline' for scripts");
  assert.match(scriptSrc, /^script-src 'self' ('sha256-[A-Za-z0-9+/]+=*' )+https:\/\/challenges\.cloudflare\.com$/);
  // The text between each plain <script> and the next </script>; and no other script tag, in any letter case.
  const html = await r.text(), inline = [];
  for (let i = html.indexOf("<script>"); i !== -1; i = html.indexOf("<script>", i + 1)) {
    inline.push(html.slice(i + "<script>".length, html.indexOf("</script>", i)));
  }
  assert.equal(inline.length, 3, "the page has three inline scripts");
  assert.equal(html.toLowerCase().split("<script").length - 1, 3, "and no other script tags");
  for (const js of inline) {
    const hash = createHash("sha256").update(js.replace(/\r\n?/g, "\n"), "utf8").digest("base64");
    assert.ok(scriptSrc.includes(`'sha256-${hash}'`), "each inline script is allowed by its hash");
  }
  assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com;/);
  assert.match(csp, /connect-src 'self';/);
});

test("the page sends HSTS, Permissions-Policy and Cross-Origin-Opener-Policy, as Englishy does", async () => {
  const r = await get(bare, "/");
  assert.equal(r.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  assert.equal(r.headers.get("permissions-policy"), "microphone=(self), camera=(), geolocation=(), payment=(), usb=()");
  assert.equal(r.headers.get("cross-origin-opener-policy"), "same-origin");
});

test("the page names its canonical address and describes its social image; robots.txt points to a sitemap", async () => {
  const html = await (await get(bare, "/")).text();
  assert.ok(html.includes(`<link rel="canonical" href="${ORIGIN}/">`), "canonical link");
  assert.match(html, /<meta property="og:image:alt" content="[^"]{20,}">/);
  assert.match(html, /<meta name="twitter:image:alt" content="[^"]{20,}">/);
  const robots = await (await get(bare, "/robots.txt")).text();
  assert.ok(robots.split("\n").includes(`Sitemap: ${ORIGIN}/sitemap.xml`), "Sitemap line");
  assert.match(robots, /^Disallow: \/api\/$/m);
  const sitemap = await get(bare, "/sitemap.xml");
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get("content-type"), /^application\/xml/);
  assert.ok((await sitemap.text()).includes(`<loc>${ORIGIN}/</loc>`), "the page is in the sitemap");
});

test("serves the manifest, icons, font, chess files and service worker", async () => {
  const m = await get(bare, "/manifest.webmanifest");
  assert.equal(m.status, 200);
  assert.equal((await m.json()).short_name, "Wind");
  for (const p of ["/favicon.ico", "/icon-192.png", "/apple-touch-icon.png"]) {
    const r = await get(bare, p);
    assert.equal(r.status, 200, p);
    await r.arrayBuffer();
  }
  const font = await get(bare, "/fonts/noto-sans-bengali-3011.woff2");
  assert.equal(font.headers.get("content-type"), "font/woff2");
  assert.deepEqual(Buffer.from(await font.arrayBuffer()), fs.readFileSync(path.join(SRC, "fonts/noto-sans-bengali-3011.woff2")));
  const piece = await get(bare, "/chess/v2/wK.svg");
  assert.equal(piece.status, 200);
  assert.match(await piece.text(), /^<svg/);
  const wasm = await get(bare, "/chess/engine/19.0.1/stockfish-19-lite-single.wasm");
  assert.equal(wasm.headers.get("content-type"), "application/wasm");
  assert.equal((await wasm.arrayBuffer()).byteLength, fs.statSync(path.join(SRC, "chess/engine/stockfish-19-lite-single.wasm")).size);
  const sw = await get(bare, "/sw.js");
  assert.equal(sw.status, 200);
  assert.match(await sw.text(), /wind-shell-v1/);
});

test("health is unchanged: it reports whether Wind has its key, and needs no session", async () => {
  assert.deepEqual(await (await get(bare, "/api/health")).json(),
    { ok: true, service: "assistant-api", configured: false, providers: { nvidia: false }, active: ["nvidia"], model: "AI assistant" });
  assert.equal((await (await get(keyed, "/api/health")).json()).configured, true);
});

test("chat without a key explains that Wind isn't set up", async () => {
  const cookie = await session(bare);
  const r = await postJson(bare, "/api/chat", { message: "hi" }, { Cookie: cookie });
  assert.equal(r.status, 503);
  assert.match((await r.json()).error, /not set up/);
});

test("chat rejects bad requests before calling any AI", async () => {
  const cookie = await session(keyed, { "CF-Connecting-IP": "198.51.100.40" });
  const cases = [
    [{ message: "" }, 400, /1–10,000 characters/],
    [{ message: "x".repeat(10001) }, 400, /1–10,000 characters/],
    [{ message: "hi", history: "nope" }, 400, /history/],
    [{ message: "hi", images: [{ mime: "image/svg+xml", data: "AAAA" }] }, 400, /Images/],
  ];
  for (const [body, status, msg] of cases) {
    const r = await postJson(keyed, "/api/chat", body, { Cookie: cookie, "CF-Connecting-IP": "198.51.100.40" });
    assert.equal(r.status, status, JSON.stringify(body).slice(0, 60));
    assert.match((await r.json()).error, msg);
  }
  const wrongMethod = await get(keyed, "/api/chat", { headers: { Cookie: cookie, "CF-Connecting-IP": "198.51.100.40" } });
  assert.equal(wrongMethod.status, 405);
});

test("other sites can't call the API", async () => {
  for (const p of ["/api/chat", "/api/session"]) {
    const r = await postJson(keyed, p, { message: "hi" }, { Origin: "https://evil.example" });
    assert.equal(r.status, 403, p);
    assert.equal((await r.json()).error, "Origin not allowed");
  }
});

test("API requests without an Origin header are refused, except GET and HEAD", async () => {
  outboundCalls.length = 0;
  for (const p of ["/api/chat", "/api/session", "/api/followups", "/api/wisp/talk"]) {
    const r = await get(keyed, p, { method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": IP }, body: JSON.stringify({ message: "hi", token: "t" }) });
    assert.equal(r.status, 403, p);
    assert.equal((await r.json()).error, "Origin not allowed");
  }
  assert.equal(siteverifyCalls().length, 0, "refused before Siteverify");
  assert.equal((await get(keyed, "/api/health")).status, 200, "GET needs no Origin");
  assert.equal((await get(keyed, "/api/session")).status, 200, "GET needs no Origin");
});

test("plain http:// is sent to the same URL on https:// with 301, pages and API alike", async () => {
  for (const [p, method] of [["/", "GET"], ["/og.jpg?v=6", "GET"], ["/api/health", "GET"], ["/api/chat", "POST"]]) {
    const r = await bare.dispatchFetch(`http://${HOST}${p}`, { method, redirect: "manual" });
    assert.equal(r.status, 301, `${method} ${p}`);
    assert.equal(r.headers.get("location"), `https://${HOST}${p}`);
  }
  // https keeps HSTS, so browsers stay there.
  assert.equal((await get(bare, "/")).headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
});

test("a page address that doesn't exist gets an HTML 404 page with the page's security headers", async () => {
  for (const p of ["/nope", "/chess/v2/zz.svg", "/chess/engine/19.0.1/nothing.js"]) {
    const r = await get(bare, p);
    assert.equal(r.status, 404, p);
    assert.match(r.headers.get("content-type"), /^text\/html/);
    assert.ok(r.headers.get("content-security-policy"), "it has the page's CSP");
    assert.equal(r.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
    const html = await r.text();
    assert.match(html, /Page not found/);
    assert.match(html, /<a href="\/">/, "it links home");
    assert.ok(!html.toLowerCase().includes("<script"), "no script");
  }
});

test("unknown paths: 404 outside /api/; under /api/ they need a session first, then 404", async () => {
  assert.equal((await get(bare, "/nope")).status, 404);
  const closed = await get(bare, "/api/nope", { headers: { "CF-Connecting-IP": IP } });
  assert.equal(closed.status, 403);
  assert.equal((await closed.json()).code, "verification_required");
  const cookie = await session(bare);
  assert.equal((await get(bare, "/api/nope", { headers: { Cookie: cookie, "CF-Connecting-IP": IP } })).status, 404);
});

// ---- Turnstile bot check ------------------------------------------------------------------------------------------

test("GET /api/session gives the public sitekey and says there is no session yet", async () => {
  const r = await get(keyed, "/api/session");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { siteKey: TURNSTILE.TURNSTILE_SITE_KEY, active: false, expiresAt: null });
});

test("every AI endpoint refuses requests without a session, before any limit or provider call", async () => {
  for (const p of AI_PATHS) {
    const r = await postJson(keyed, p, { message: "hi" }, { "CF-Connecting-IP": "198.51.100.50" });
    assert.equal(r.status, 403, p);
    const j = await r.json();
    assert.equal(j.code, "verification_required", p);
    assert.match(j.error, /security check/);
  }
  assert.equal(outboundCalls.length, 0, "nothing was fetched");
});

test("refused requests don't use up the visitor's CHAT_LIMITER bucket", async () => {
  const ip = "198.51.100.60";   // `limited` allows 2 a minute per endpoint and IP
  for (let i = 0; i < 5; i++) assert.equal((await postJson(limited, "/api/followups", { q: "hi", a: "hello" }, { "CF-Connecting-IP": ip })).status, 403);
  const cookie = await session(limited, { "CF-Connecting-IP": ip });
  for (let i = 0; i < 2; i++) {
    const r = await postJson(limited, "/api/followups", { q: "hi", a: "hello" }, { Cookie: cookie, "CF-Connecting-IP": ip });
    assert.notEqual(r.status, 403, `request ${i + 1}`);
    assert.notEqual(r.status, 429, `request ${i + 1} is within the limit of 2`);
  }
  const third = await postJson(limited, "/api/followups", { q: "hi", a: "hello" }, { Cookie: cookie, "CF-Connecting-IP": ip });
  assert.equal(third.status, 429, "the limit itself still applies");
});

test("the daily cap is counted by the UsageCap Durable Object in the Workers runtime", async () => {
  const ip = "198.51.100.90", cookie = await session(capped, { "CF-Connecting-IP": ip });
  const first = await postJson(capped, "/api/followups", { q: "hi", a: "hello" }, { Cookie: cookie, "CF-Connecting-IP": ip });
  assert.notEqual(first.status, 429, "the first request is within the cap of 1");
  const second = await postJson(capped, "/api/followups", { q: "hi", a: "hello" }, { Cookie: cookie, "CF-Connecting-IP": ip });
  assert.equal(second.status, 429, "the second is over it");
  assert.equal((await second.json()).code, "daily_limit");
  assert.ok(Number(second.headers.get("retry-after")) > 0, "Retry-After until midnight UTC");
});

test("a passing token starts an hour-long session in a locked-down cookie", async () => {
  const r = await postJson(keyed, "/api/session", { token: "token-from-the-widget" }, { "CF-Connecting-IP": "198.51.100.70" });
  assert.equal(r.status, 200);
  const j = await r.json(), now = Math.floor(Date.now() / 1000);
  assert.equal(j.ok, true);
  assert.ok(j.expiresAt > now + 3500 && j.expiresAt <= now + 3600);
  const sc = r.headers.get("set-cookie");
  assert.match(sc, /^__Host-wind-ai=\d{10}\.[A-Za-z0-9_-]{43}; /);
  for (const attr of ["Max-Age=3600", "Path=/", "Secure", "HttpOnly", "SameSite=Strict"]) assert.ok(sc.includes(attr), attr);
  assert.ok(!/Domain=/i.test(sc));
  const sent = new URLSearchParams(siteverifyCalls()[0].body);
  assert.equal(sent.get("secret"), TURNSTILE.TURNSTILE_SECRET_KEY);
  assert.equal(sent.get("response"), "token-from-the-widget");
  assert.equal(sent.get("remoteip"), "198.51.100.70");
  const st = await (await get(keyed, "/api/session", { headers: { Cookie: cookieOf(r), "CF-Connecting-IP": "198.51.100.70" } })).json();
  assert.equal(st.active, true);
  assert.equal(st.expiresAt, j.expiresAt);
});

test("tokens Siteverify rejects, or for another hostname, get a 403 and no cookie", async () => {
  for (const v of [
    { success: false, "error-codes": ["invalid-input-response"] },
    { success: false, "error-codes": ["timeout-or-duplicate"] },
    { success: true, hostname: "evil.example" },
    { success: true, hostname: "example.com" },
    { success: true },
    { success: "true", hostname: HOST },
  ]) {
    verify = v;
    const r = await postJson(keyed, "/api/session", { token: "bad-token" });
    assert.equal(r.status, 403, JSON.stringify(v));
    assert.equal((await r.json()).code, "verification_failed");
    assert.equal(r.headers.get("set-cookie"), null);
  }
});

test("a missing, empty or oversized token gets a 403 without calling Siteverify", async () => {
  for (const body of [{}, { token: "" }, { token: 7 }, { token: "x".repeat(2049) }]) {
    const r = await postJson(keyed, "/api/session", body);
    assert.equal(r.status, 403, JSON.stringify(body).slice(0, 30));
    assert.equal((await r.json()).code, "verification_failed");
  }
  assert.equal(siteverifyCalls().length, 0);
});

test("fails closed (503) when Siteverify can't be reached or has an error of its own", async () => {
  for (const v of [
    () => { throw new Error("network down"); },
    new Response("busy", { status: 500 }),
    new Response("not json", { status: 200 }),
    { success: false, "error-codes": ["internal-error"] },
    { success: false, "error-codes": ["invalid-input-secret"] },
  ]) {
    verify = v;
    const r = await postJson(keyed, "/api/session", { token: "token" });
    assert.equal(r.status, 503);
    assert.equal((await r.json()).code, "verification_unavailable");
    assert.equal(r.headers.get("set-cookie"), null);
  }
});

test("fails closed (503) when the Turnstile settings are missing", async () => {
  const s = await postJson(unset, "/api/session", { token: "token" });
  assert.equal(s.status, 503);
  assert.equal((await s.json()).code, "verification_unavailable");
  for (const p of AI_PATHS) {
    const r = await postJson(unset, p, { message: "hi" });
    assert.equal(r.status, 503, p);
    assert.equal((await r.json()).code, "verification_unavailable");
  }
  assert.equal(outboundCalls.length, 0);
});

test("expired, tampered, copied or forged session cookies are refused", async () => {
  const now = Math.floor(Date.now() / 1000), good = await signCookie({ exp: now + 600 });
  const ok = await postJson(bare, "/api/chat", { message: "hi" }, { Cookie: `other=1; ${good}` });
  assert.equal(ok.status, 503, "a valid cookie passes the check (bare has no NVIDIA key)");
  const mac = good.split(".")[1];
  const cases = {
    expired: await signCookie({ exp: now - 1 }),
    "from too far in the future": await signCookie({ exp: now + 7200 }),
    "for another site": await signCookie({ exp: now + 600, host: "evil.example" }),
    "for another network": await signCookie({ exp: now + 600, net: "198.51.100.1" }),
    "with another secret": await signCookie({ exp: now + 600, secret: "0x4AAAAAAAother-secret" }),
    "with a changed expiry": `__Host-wind-ai=${now + 900}.${mac}`,
    "with a changed signature": `__Host-wind-ai=${now + 600}.${mac.slice(0, -2)}${mac.endsWith("AA") ? "BB" : "AA"}`,
    garbage: "__Host-wind-ai=hello",
  };
  for (const [name, cookie] of Object.entries(cases)) {
    const r = await postJson(bare, "/api/chat", { message: "hi" }, { Cookie: cookie });
    assert.equal(r.status, 403, name);
    assert.equal((await r.json()).code, "verification_required", name);
  }
});

test("a session follows the visitor's network: one IPv4 address, or one IPv6 /64", async () => {
  const cookie = await session(bare, { "CF-Connecting-IP": "2001:db8:abcd:12::1" });
  const same = await postJson(bare, "/api/chat", { message: "hi" }, { Cookie: cookie, "CF-Connecting-IP": "2001:0db8:abcd:0012:ffff:1:2:3" });
  assert.equal(same.status, 503, "same /64: passes the check");
  const other = await postJson(bare, "/api/chat", { message: "hi" }, { Cookie: cookie, "CF-Connecting-IP": "2001:db8:abcd:13::1" });
  assert.equal(other.status, 403);
});

test("Cloudflare's test keys need no special case: their result names example.com, which only local runs allow", async () => {
  verify = { success: true, hostname: "example.com" };
  const r = await postJson(dummy, "/api/session", { token: "XXXX.DUMMY.TOKEN.XXXX" });
  assert.equal(r.status, 200);
  const live = await postJson(keyed, "/api/session", { token: "XXXX.DUMMY.TOKEN.XXXX" });
  assert.equal(live.status, 403, "with the live hostname, a test key can't start a session");
});

test("/api/session is open for GET and POST only, and its POST has its own size limit", async () => {
  const put = await get(keyed, "/api/session", { method: "PUT", headers: { Origin: ORIGIN } });
  assert.equal(put.status, 403, "other methods need a session like any route");
  assert.equal((await put.json()).code, "verification_required");
  const big = await postJson(keyed, "/api/session", { token: "t", pad: "x".repeat(5000) }, { "CF-Connecting-IP": "198.51.100.80" });
  assert.equal(big.status, 413);
});

test("logs never contain a token, the secret or a visitor's IP address", async () => {
  verify = { success: false, "error-codes": ["invalid-input-response"] };
  await postJson(keyed, "/api/session", { token: "secret-token-value" }, { "CF-Connecting-IP": "198.51.100.90" });
  verify = () => { throw new Error("down"); };
  await postJson(keyed, "/api/session", { token: "secret-token-value" }, { "CF-Connecting-IP": "198.51.100.90" });
  await postJson(unset, "/api/chat", { message: "hi" }, { "CF-Connecting-IP": "198.51.100.90" });
  await new Promise((r) => setTimeout(r, 1000));   // let workerd's output arrive
  assert.match(logs, /turnstile_rejected/);
  assert.match(logs, /turnstile_siteverify_unreachable/);
  assert.match(logs, /turnstile_not_configured/);
  for (const v of ["secret-token-value", TURNSTILE.TURNSTILE_SECRET_KEY, "198.51.100.90"]) assert.ok(!logs.includes(v), `logs leak ${v}`);
});
