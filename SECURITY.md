# Security

Please report security problems privately, not in a public issue: use **Security > Report a vulnerability** in this repository. Include the page or file, what an attacker could do, and the steps to reproduce.

Only the live site is supported: https://assistant-api.assistant-service.workers.dev (Cloudflare Worker `assistant-api`). API keys live only on Cloudflare as Worker secrets; never paste one into an issue or pull request.

## How the AI endpoints are protected

The AI endpoints (`/api/chat`, `/api/followups`, `/api/wisp/*`, `/api/chess/*`) use the owner's NVIDIA, Groq, Tavily and LangSearch keys and need no account, so they are guarded in this order:

1. **Origin check.** A request from another website's page is refused; this does not stop scripts.
2. **Turnstile bot check.** Every AI request needs a session cookie that the Worker issues only after Cloudflare Turnstile's Siteverify accepts a token (checking `success`, the hostname and the action). The cookie is signed with a key derived from `TURNSTILE_SECRET_KEY`, lasts an hour and only works from the network (IPv4 address or IPv6 /64) it was issued to. Requests without it get `403` before any limit is counted or any provider is called. If Siteverify can't be reached, the check **fails closed**: no session, and the AI endpoints answer `503`. See the README section "Bot check (Turnstile)".
3. **Per-visitor limit.** `CHAT_LIMITER`: 30 requests a minute per IP, counted separately for each endpoint (and for `/api/session`). There is no daily or global cap.

Turnstile tokens, secrets and visitors' IP addresses are never logged.
