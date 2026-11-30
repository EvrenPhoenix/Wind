# Security

Please report security problems privately, not in a public issue: use **Security > Report a vulnerability** in this repository. Include the page or file, what an attacker could do, and the steps to reproduce.

Only the live site is supported: https://assistant-api.assistant-service.workers.dev (Cloudflare Worker `assistant-api`). API keys live only on Cloudflare as Worker secrets; never paste one into an issue or pull request.

## How the AI endpoints are protected

The AI endpoints (`/api/chat`, `/api/followups`, `/api/wisp/*`, `/api/chess/*`) use the owner's NVIDIA, Groq, Tavily and LangSearch keys and need no account, so they are guarded in this order:

1. **Origin check.** A request from another website's page is refused, and so is any API request other than GET or HEAD that has no `Origin` header (browsers always send one with a POST). This does not stop scripts that fake the header.
2. **Turnstile bot check, on by default.** Every `/api/` request needs a session cookie, except the few routes on `OPEN_API_ROUTES` in `src/worker/turnstile.js` (health and the session endpoint itself), none of which reaches a provider. The Worker issues the cookie only after Cloudflare Turnstile's Siteverify accepts a token (checking `success` and the hostname). The cookie is signed with a key derived from `TURNSTILE_SECRET_KEY`, lasts an hour and only works from the network (IPv4 address or IPv6 /64) it was issued to. Requests without it get `403` before any limit is counted or any provider is called. If Siteverify can't be reached, the check **fails closed**: no session, and protected routes answer `503`. `test/turnstile-guard.test.mjs` fails CI if an endpoint can reach a provider without a session. See the README section "Bot check (Turnstile)".
3. **Per-visitor limit.** `CHAT_LIMITER`: 30 requests a minute per IP, counted separately for each endpoint (and for `/api/session`).
4. **Daily caps.** At most `AI_DAILY_LIMIT_PER_CLIENT` (400) requests to the six AI endpoints a UTC day per visitor network (the IPv4 address, or the IPv6 /64) and `AI_DAILY_GLOBAL_LIMIT` (3000) for everyone. One Durable Object, `UsageCap` (`src/worker/usage.js`, binding `USAGE`), counts them, so the global cap holds across every Cloudflare location. A request counts only after the Turnstile check, its `CHAT_LIMITER` bucket and the endpoint's own checks, just before its first provider call; a request over a cap gets `429 daily_limit` with `Retry-After` until midnight UTC and is not counted. If the counter can't be reached, AI requests are refused (`503 usage_unavailable`, logged as `usage_cap_unavailable` so the "Worker errors (logged)" monitor sees it): the caps fail closed.

Turnstile tokens, secrets and visitors' IP addresses are never logged. `AGENTS.md` holds the rule every person and AI agent changing this repository follows.
