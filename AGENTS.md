# AGENTS.md

Rules for everyone who changes this repository: people and every AI agent (Claude Code, GitHub Copilot, Cursor,
OpenAI Codex, Google Jules, Gemini, Devin, Windsurf and others), on a computer or in the cloud. Read this file before
changing code.

<!-- BEGIN shared-rule:paid-ai-turnstile -->
## Rule: paid AI and search providers stay behind Turnstile

Every endpoint that calls a paid AI or search provider (today NVIDIA, Groq, Tavily and LangSearch; any added later)
goes through the one shared Turnstile check. If a change can't follow this rule, stop and ask the owner.

- **One shared check.** `tsRequire` in `src/worker/turnstile.js`, called by the fetch handler in `src/worker/api.js`.
  Don't write a second check, and don't call a provider from anywhere that bypasses it. The page calls these
  endpoints with `aiFetch()` from `src/page/js/turnstile.js`, never plain `fetch()`.
- **Deny by default.** Every `/api/` request needs a valid session unless its route is on `OPEN_API_ROUTES` in
  `src/worker/turnstile.js`, the short list of exceptions with a comment on each. Put every endpoint under `/api/`,
  and never put a route that reaches a provider on that list.
- **Siteverify, on the server only.** The Worker checks each Turnstile token with Siteverify and requires `success`
  and the site's `hostname`. A check done only in the browser counts for nothing. Tokens are single use, expire after
  300 seconds and are at most 2048 characters.
- **Refuse before any provider call.** A missing, invalid or expired session gets 403 (`verification_required` or
  `verification_failed`) before any `CHAT_LIMITER` bucket, quota or provider call. When the check itself can't run
  (Siteverify unreachable, settings missing) the answer is 503 `verification_unavailable`: fail closed, never let the
  request through.
- **No bypasses.** No bypass flags, environment switches, debug or development skips, and no allowlisted IP
  addresses, origins or user agents.
- **The secret stays in Cloudflare.** `TURNSTILE_SECRET_KEY` is a Worker secret only: never in the repository, a
  log, a test, an issue, a pull request or a chat.
- **The guard test lists every AI endpoint.** `AI_ROUTES` in `test/turnstile-guard.test.mjs` names every endpoint
  that reaches a provider; add new ones there. The guard test runs in `npm test` and in the CI job `test`, and must
  pass.
- **Never weaken the guard test or this rule to make CI pass.** Fix the code, or stop and ask the owner.
- **Pair it with rate limits and daily caps.** Keep `CHAT_LIMITER` and the daily per-client and global caps
  (`AI_DAILY_LIMIT_PER_CLIENT`, `AI_DAILY_GLOBAL_LIMIT`, counted by the `UsageCap` Durable Object in
  `src/worker/usage.js`; every AI endpoint calls `dailyCap`) in front of every provider call. The caps fail closed:
  if the counter can't be reached, the request is refused.
<!-- END shared-rule:paid-ai-turnstile -->

## Code Review Rules

Treat each of these as blocking (request changes):

1. An endpoint that can reach a paid AI or search provider without passing the shared check (`tsRequire`), an
   endpoint outside `/api/`, a page call to one with plain `fetch()`, or a new `OPEN_API_ROUTES` entry that reaches a
   provider.
2. Any fail-open path: a request that reaches a provider, a `CHAT_LIMITER` bucket or a quota when Siteverify fails,
   times out or is skipped, or when the Turnstile settings are missing; any bypass flag or development skip.
3. Verification done only in the browser, or a token or session accepted without the server's Siteverify check of
   `success` and `hostname`.
4. A change that weakens, skips or deletes the guard test, its `AI_ROUTES` list, the drift check
   (`test/agent-rules.test.mjs`), the CI step that runs them, or the rule above (including its word-for-word copy in
   `.github/copilot-instructions.md`).
5. A secret (`TURNSTILE_SECRET_KEY`, `NVIDIA_API_KEY` or any other provider key) in code, configuration, logs or
   tests.

## About this repository

The source of the live site, the Cloudflare Worker `assistant-api` (https://assistant-api.assistant-service.workers.dev).
`README.md` describes the files and commands, and `SECURITY.md` how the AI endpoints are guarded. `CLAUDE.md` holds
further notes that apply to every agent (language, place, Wind Bot, the renderer's golden file, npm overrides).

- Secrets live only on Cloudflare; every deploy keeps them, and `wrangler.jsonc` lists them under
  `secrets.required`.
- `wrangler.jsonc` is the live configuration: a change there changes the live site at the next deploy. Preview links
  stay off.
- The owner deploys by hand via the manual GitHub Actions workflow `.github/workflows/deploy.yml` (`workflow_dispatch`
  from `main`, using the `production` environment), or from a local machine with `npm run deploy` as a fallback. CI
  tests every push and pull request but never deploys automatically. Never ask for, store or use the owner's Cloudflare
  or GitHub tokens.
- `CLAUDE.md` imports this file, `.github/copilot-instructions.md` holds a word-for-word copy of the rule above, and
  `.gemini/settings.json` points Gemini here. `test/agent-rules.test.mjs` checks that they stay in step: change the
  rule here first, then copy it.
