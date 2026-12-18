# Wind

**Live site:** https://assistant-api.assistant-service.workers.dev (Cloudflare Worker `assistant-api`)

Wind — Personal AI is your personal AI assistant for stories, code, plans and ideas: fast answers with live web
sources, Wisp the companion, and chess against Wind Bot.

**This repository is the live site's source.** Building `main` reproduces the deployed Worker byte for byte. Deploys
are made by hand via GitHub Actions or `npm run deploy` as a fallback (see [Deploying](#deploying)); CI tests every
change and never deploys automatically.

## Working on it

Use Node.js 22.12 or newer (`.nvmrc` names 22, the version CI uses).

```bash
npm install
```

```bash
npm test
```

```bash
npm run build
```

`npm run format` formats the build script and the tests with Prettier, and `npm run format:check` (run by CI)
checks them. It leaves `src/` alone, because those files go into the live Worker byte for byte, and it leaves the
Turnstile rule, its copies and the tests that guard it alone too (see `.prettierignore`).

1. Change files under `src/`.
2. Run `npm test`.
3. Push to `main` (CI runs the tests again; it never deploys), then run `npm run deploy` to put the change on the
   live site.

`npm run build` writes the Worker to `dist/`: `worker.js`, with the page and every file it serves inside, and the
chess engine.

## Running it locally

```bash
npm run build
cp .dev.vars.example .dev.vars   # fill in the keys you need; never commit .dev.vars
npx wrangler dev
```

`.dev.vars` holds the secrets for local runs only. Without `NVIDIA_API_KEY`, the page still loads and chat answers
that Wind isn't set up. `npm run dev` runs `wrangler dev` too, and Wrangler builds `dist/` first.

## Files

| Path | What it is |
|---|---|
| `src/worker/shell.js` | Serves the page and its files (icons, manifest, font, chess pieces, Stockfish, Wisp's shading script, service worker). Large embedded files appear as `__embed("NAME")`, and the build fills them in. |
| `src/worker/turnstile.js` | The bot check in front of the AI endpoints: `/api/session` and the session cookie (see [Bot check](#bot-check-turnstile)). |
| `src/worker/usage.js` | The daily caps on the AI endpoints and `UsageCap`, the Durable Object that counts them (see [Daily caps](#daily-caps)). |
| `src/worker/api.js` | The API: `/api/chat` (NVIDIA models, web research, weather), `/api/followups`, `/api/wisp/*`, `/api/chess/*`, `/api/health`. Its fetch handler first sends plain `http://` requests to `https://` (301; workers.dev has no "Always Use HTTPS" setting). |
| `src/page/index.html` | The page markup. `/*@embed …*/` marks where the stylesheet and scripts go. |
| `src/page/styles.css` | All of the page's styles. |
| `src/page/boot-theme.js`, `boot-sidebar.js` | Two tiny scripts that run before the page draws (theme, sidebar). |
| `src/page/js/turnstile.js` | `aiFetch()`, which every AI request uses: it gets a Turnstile session first when the page has none. |
| `src/page/js/markdown.js` | The reply renderer: Markdown, maths, chemistry, code highlighting, citations, and the Bengali digit and letter rules. |
| `src/page/js/app.js` | The chat: storage, streaming playback, sending, sources, weather card, read aloud, history. |
| `src/page/js/comeback.js` | Follow-up questions, Share, Wisp's "has something to say" dot, and the chess record. |
| `src/page/js/chess-rules.js`, `chess-ui.js`, `chess-bot.js` | Chess rules and a fallback engine, the board (Stockfish runs in a Web Worker), and the talking bot. |
| `src/page/js/wisp.js` | Wisp the mascot: 32 feelings, its chat, and its memory. |
| `src/page/js/tabs.js` | The Chat, Wisp and Games tabs. |
| `src/page/js/_begin.js`, `_end.js` | The wrapper that turns the modules into one script. |
| `src/wisp-shade.js` | Wisp's clay lighting, run in a Web Worker. |
| `src/icons/`, `src/fonts/`, `src/chess/`, `src/manifest.webmanifest` | Embedded files. `index.json` files keep their order and encoding. The licence notes `src/fonts/OFL.txt` and `src/chess/engine/README.md` are not embedded. |
| `build.mjs` | The build: empties `dist/`, then puts `src/` together into `dist/worker.js` and `dist/stockfish-19-lite-single.bin` (`assemble()` does the putting together in memory). |
| `AGENTS.md`, `CLAUDE.md`, `.github/copilot-instructions.md`, `.gemini/settings.json` | The rules every person and AI agent follows here: `AGENTS.md` holds them, `CLAUDE.md` imports it, the Copilot file copies its shared rule word for word, and the Gemini setting points at it. |
| `wrangler.jsonc` | The live Worker's Cloudflare settings. Changing one here changes it on the live site at the next deploy. |
| `test/` | The tests (below). |
| `LICENSE`, `THIRD_PARTY_NOTICES.md`, `SECURITY.md` | The MIT licence for Wind's own code, the licences of the third-party parts, and how to report a security problem. |
| `.dev.vars.example` | The secret names `npx wrangler dev` reads. Copy it to `.dev.vars`, which is never committed. |
| `.github/`, `.editorconfig`, `.gitattributes`, `.npmrc`, `.nvmrc` | CI and Dependabot, editor and line-ending settings, exact npm versions, and the Node version. |

## Tests

`npm test` runs these sets. None reaches an AI provider. CI runs them with `TURNSTILE_LIVE_SITEVERIFY=1`, which adds a
check against the real Siteverify with Cloudflare's public test keys.

- **Worker**: the Worker runs locally under Miniflare. It serves the page, manifest, icons, font, chess files and
  service worker. It answers the health check and rejects bad chat requests, wrong methods and other sites' calls.
  The Turnstile tests (Siteverify is mocked) cover passing, rejected, missing and oversized tokens, expired, tampered
  and copied cookies, Siteverify being down or settings missing (503, fail closed), that refused requests never count
  against `CHAT_LIMITER`, and that logs never hold a token, the secret or an IP address.
- **Turnstile guard** (`test/turnstile-guard.test.mjs`): runs the built Worker under plain Node, so it also works
  where workerd can't start. It fails if any `/api/` route can reach a provider without a session, if
  `OPEN_API_ROUTES` stops matching what the fetch handler serves before the check, if an endpoint is dispatched
  outside `/api/`, or if a new AI endpoint is not listed in its `AI_ROUTES`.
- **Daily caps** (`test/daily-cap.test.mjs`, plain Node): the real `UsageCap` on an in-memory storage. Fails if an AI
  endpoint isn't capped, counts a refused request, misses a 429 or its `Retry-After`, or lets a request through when
  the counter can't be reached.
- **Agent rules** (`test/agent-rules.test.mjs`): fails if `AGENTS.md`, `CLAUDE.md`, the Copilot file or the Gemini
  setting drift apart.
- **Renderer**: 45 sample replies, each finished and cut at five points mid-stream, plus 11 tricky half-written
  prefixes, must render exactly as in `test/golden/renderer.json`. To record new output on purpose after changing
  the renderer: `UPDATE_GOLDEN=1 node --test test/renderer.test.mjs`.

## Deploying

Deploys are made by hand from `main` via **Actions → Deploy → Run workflow** (`.github/workflows/deploy.yml`), which
uses the `production` environment (`CLOUDFLARE_API_TOKEN` secret and `CLOUDFLARE_ACCOUNT_ID` variable), runs the full
install, tests and build, deploys with Wrangler, downloads the deployed Worker to verify `worker.js` and
`stockfish-19-lite-single.bin` match `dist/` byte for byte, and checks `GET /api/health`. As a fallback, run
`npm run deploy` locally (Wrangler uses `CLOUDFLARE_API_TOKEN` from the environment, or a `npx wrangler login`
session).

- `.github/workflows/ci.yml` tests every push to `main` and every pull request, builds the Worker and checks the
  bundle with `wrangler deploy --dry-run`. It never deploys, so pushing never changes the live site.
- Secrets live on Cloudflare only; every deploy keeps them. `wrangler.jsonc` lists them under `secrets.required`, so
  a deploy stops with an error if one is missing. Set or rotate one with
  `npx wrangler secret put <NAME> --name assistant-api` (it asks for the value; never put it in a file, a commit or a
  log). That command deploys a new version straight away. The live Worker has these seven, and no others:

  | Secret | What it is for |
  | --- | --- |
  | `NVIDIA_API_KEY` | Wind's chat replies and the web-search planner (NVIDIA), and the fallback for the two keys below when they are rate-limited |
  | `NVIDIA_FACE_KEY` | The faces of Wind Bot (chess) and Wisp (NVIDIA) |
  | `NVIDIA_TALK_KEY` | Wind Bot's and Wisp's lines, and the follow-up question chips under a reply (NVIDIA) |
  | `LANGSEARCH_API_KEY` | Web search, tried first |
  | `TAVILY_API_KEY` | Web search when LangSearch finds nothing, news it lacks, and High mode |
  | `GROQ_API_KEY` | Web search as the last resort (a Groq model's built-in browser search) |
  | `TURNSTILE_SECRET_KEY` | The bot check in front of the AI endpoints (Siteverify and the session cookie; below) |
- After a deploy, `GET /api/health` answers `{"ok":true,"service":"assistant-api",...}`: the uptime check, the same
  convention as Englishy's (`{"ok":true,"service":"englishy"}`), plus `configured`, `providers`, `active` and `model`,
  which older open pages still read.
- Preview links (Version URLs) are off on purpose (`"preview_urls": false` in `wrangler.jsonc`).
- To undo a bad deploy, put the previous version back: `npx wrangler rollback` (or choose a version in the
  Cloudflare dashboard, Workers & Pages > assistant-api > Deployments). Then revert the commit on `main`, so the next
  deploy doesn't bring it back.

## Daily caps

`CHAT_LIMITER` only brakes bursts, so the six AI endpoints also have daily caps (`src/worker/usage.js`): at most
`AI_DAILY_LIMIT_PER_CLIENT` (400) requests a UTC day per visitor network (the IPv4 address, or the IPv6 /64) and
`AI_DAILY_GLOBAL_LIMIT` (3000) for everyone; both are set in `wrangler.jsonc`. Every request to an AI endpoint counts
once, after the Turnstile check, its `CHAT_LIMITER` bucket and its own checks. One chat message usually counts 2: the
reply (`/api/chat`), then its follow-up question chips (`/api/followups`). Wisp and Wind Bot's faces and lines count
one each. A request over a cap gets `429` with `code: "daily_limit"` and `Retry-After` until midnight UTC, and is not
counted.

One Durable Object, `UsageCap` (binding `USAGE`, created by the `migrations` entry in `wrangler.jsonc`), keeps the
counts, so the caps hold across every Cloudflare location. Its SQLite storage is part of the Workers Free plan: past
the free daily limits a call fails, and nothing is billed. If the counter can't be reached, AI requests are refused
(`503`, `code: "usage_unavailable"`) and the error is logged as `usage_cap_unavailable`: the caps fail closed.

## Bot check (Turnstile)

The six AI endpoints (`/api/chat`, `/api/followups`, `/api/wisp/talk`, `/api/wisp/face`, `/api/chess/face`,
`/api/chess/talk`) spend the owner's NVIDIA, Groq, Tavily and LangSearch keys and need no account. The origin check
only stops other websites' pages, and `CHAT_LIMITER` counts per IP, so Cloudflare Turnstile checks that a real
browser is asking:

1. Before its first AI request, the page (`aiFetch()` in `src/page/js/turnstile.js`) asks `GET /api/session` whether
   it has a session. If not, it loads Turnstile's script from `https://challenges.cloudflare.com` and runs one
   challenge. The "Wind AI features" widget is in Managed mode with appearance "interaction-only": most visitors see
   nothing, and a small panel appears only when Turnstile wants a tick.
2. The page sends the single-use token to `POST /api/session`. The Worker checks it with Siteverify (the secret, the
   token and `CF-Connecting-IP`; then `success` and the `hostname` against `TURNSTILE_HOSTNAMES`; there is one widget
   per hostname, so the sitekey and hostname tie a token to this site) and sets a signed, HttpOnly, `SameSite=Strict`
   cookie, `__Host-wind-ai`, that lasts an hour.
3. **Protected by default.** The fetch handler serves only the routes on `OPEN_API_ROUTES`
   (`src/worker/turnstile.js`: `GET /api/health` and `GET`/`POST /api/session`) before the check. Every other `/api/`
   request, of any method, needs the cookie (`tsRequire`), checked before any route, `CHAT_LIMITER` bucket or provider
   call, so an endpoint added later under `/api/` is covered automatically. Without a valid session the answer is
   `403` with `code: "verification_required"`, and the page runs a new check and sends the request once more. A
   rejected token gets `403 verification_failed`.

The cookie is an HMAC (keyed from `TURNSTILE_SECRET_KEY`) over its expiry, the hostname and the visitor's network (the
IPv4 address, or the IPv6 /64), so one solved challenge can't be copied to other networks or forged.

**Fail closed.** If Siteverify can't be reached or reports an error on its side, or `TURNSTILE_SITE_KEY`,
`TURNSTILE_SECRET_KEY` or `TURNSTILE_HOSTNAMES` is missing, no session is issued and protected routes answer
`503 verification_unavailable`, logged at error level (the "Worker errors (logged)" monitor sees it). The page,
chess against Stockfish and `/api/health` keep working. There is no bypass flag or development skip.

The sitekey and hostname are public and live in `wrangler.jsonc`; the widget allows only
`assistant-api.assistant-service.workers.dev`. The page CSP allows `https://challenges.cloudflare.com` in
`script-src` and `frame-src`. The page's own inline scripts are allowed by their SHA-256 hashes, which `build.mjs`
works out at build time (no `'unsafe-inline'` for scripts), and the service worker never handles `/api/` or other
sites. For local runs, `.dev.vars.example` has Cloudflare's public test keys and `TURNSTILE_HOSTNAMES=example.com`,
the hostname their Siteverify result names; with the live hostname a test key never passes. `AGENTS.md` holds the
rule for people and AI agents.

## Licence

Wind's own code is under the MIT licence (see [LICENSE](LICENSE)). The third-party parts keep their own licences,
listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md): the Stockfish.js chess engine (GPL-3.0), the chess
pieces (CC BY-NC-SA 4.0, non-commercial use only) and the Noto Sans Bengali font (OFL-1.1).
