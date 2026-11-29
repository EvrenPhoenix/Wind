// ============================================================================
// Wind's bot check (Cloudflare Turnstile). Every request to an AI endpoint goes through aiFetch(). Before the first
// one, the page asks /api/session whether it has a session; if not, it loads Turnstile's script (only then), runs one
// Managed challenge and sends the single-use token to POST /api/session, which sets a session cookie for an hour.
// Most visitors see nothing: the small panel at the bottom appears only when Turnstile wants a tick
// (appearance "interaction-only"). The check is shared by all requests waiting for it, and it isn't cancelled when a
// request gives up (Wisp and Wind Bot use short timeouts), so a slow check still serves the next request.
// The service worker never touches /api/ or other sites; the page CSP allows https://challenges.cloudflare.com.
// ============================================================================
const TS_SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", TS_TIMEOUT = 120000, TS_RENEW = 60000;
const TS_TEXT = {
  unavailable: "**Security check unavailable.** Wind couldn't load the quick check that keeps its AI safe from bots. Check your connection (or any blocker for challenges.cloudflare.com) and try again.",
  failed: "**The security check didn't go through.** Please try again.",
  unsupported: "**This browser can't run Wind's security check.** Please try another browser.",
  timeout: "**The security check timed out.** Please try again.",
};
let tsEnds = 0, tsStarting = null, tsLoading = null;   // tsEnds: when this page's session cookie (HttpOnly) ends, in ms
const tsError = kind => Object.assign(new Error(TS_TEXT[kind]), { notice: true, verification: kind });
function tsLoad() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!tsLoading) tsLoading = new Promise((resolve, reject) => {
    const s = document.createElement("script"); s.src = TS_SCRIPT; s.async = true;
    s.onload = () => window.turnstile ? resolve(window.turnstile) : reject(tsError("unavailable"));
    s.onerror = () => { s.remove(); reject(tsError("unavailable")); };
    document.head.append(s);
  }).catch(e => { tsLoading = null; throw e; });   // the next request tries again
  return tsLoading;
}
// one challenge: resolves with its token (single use, valid 300 s, so it is sent straight away)
async function tsChallenge(siteKey, action) {
  const turnstile = await tsLoad();
  return new Promise((resolve, reject) => {
    const box = document.createElement("div"), note = document.createElement("p"), slot = document.createElement("div");
    box.className = "tsbox"; box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Security check"); box.setAttribute("aria-hidden", "true");
    note.textContent = "Quick security check before Wind replies:"; box.append(note, slot); document.body.append(box);
    let id = null, failures = 0, done = false;
    const finish = (err, token) => {
      if (done) return; done = true; clearTimeout(timer);
      if (id !== null) try { turnstile.remove(id); } catch (e) {}
      box.remove(); if (err) reject(err); else resolve(token);
    };
    const timer = setTimeout(() => finish(tsError("timeout")), TS_TIMEOUT);
    try {
      id = turnstile.render(slot, {
        sitekey: siteKey, action, appearance: "interaction-only",
        theme: document.documentElement.dataset.theme === "light" ? "light" : "dark",
        callback: token => finish(null, token),
        // 110xxx: the widget is misconfigured (sitekey or hostname); 200xxx: its frame couldn't load. Retrying won't help.
        "error-callback": code => { if (/^(110|200)/.test(String(code))) finish(tsError("unavailable")); else if (++failures >= 2) finish(tsError("failed")); return true; },
        "unsupported-callback": () => finish(tsError("unsupported")),
        "before-interactive-callback": () => { box.classList.add("show"); box.removeAttribute("aria-hidden"); },
      }) ?? null;
      if (id === null) finish(tsError("unavailable"));
    } catch (e) { finish(tsError("unavailable")); }
  });
}
async function tsStart() {
  const s = await fetch("/api/session", { headers: { Accept: "application/json" } });
  if (!s.ok) throw tsError("unavailable");
  const st = await s.json();
  if (st.active && st.expiresAt && st.expiresAt * 1000 - TS_RENEW > Date.now()) { tsEnds = st.expiresAt * 1000; return; }
  if (!st.siteKey) throw tsError("unavailable");
  const token = await tsChallenge(st.siteKey, st.action);
  const r = await fetch("/api/session", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ token }) });
  let j = {}; try { j = await r.json(); } catch (e) {}
  if (r.status === 429) throw Object.assign(new Error("**Slow down a little.** Try again in a few seconds."), { notice: true });
  if (!r.ok) throw tsError(j.code === "verification_failed" ? "failed" : "unavailable");
  tsEnds = j.expiresAt * 1000;
}
// wait for `p`, but stop waiting (AbortError) when `signal` aborts
function tsWait(p, signal) {
  if (!signal) return p;
  return new Promise((resolve, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}
async function tsEnsure(signal) {
  if (tsEnds - TS_RENEW > Date.now()) return;
  if (!tsStarting) tsStarting = tsStart().finally(() => { tsStarting = null; });
  await tsWait(tsStarting, signal);
}
// fetch() for Wind's AI endpoints: makes sure the page has a session first, and if the Worker asks for a new check
// (the session ended, or the visitor changed network) runs one and sends the request once more
async function aiFetch(path, init = {}) {
  await tsEnsure(init.signal);
  let r = await fetch(path, init);
  if (r.status === 403) {
    let code = ""; try { code = (await r.clone().json()).code; } catch (e) {}
    if (code === "verification_required") { tsEnds = 0; await tsEnsure(init.signal); r = await fetch(path, init); }
  }
  return r;
}
