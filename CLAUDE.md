@AGENTS.md

All shared rules for AI agents live in AGENTS.md; open and follow it before changing code.

# Wind: notes for Claude

This repository is the source of the live site: the Cloudflare Worker `assistant-api`, at
https://assistant-api.assistant-service.workers.dev. Building `main` reproduces the live Worker byte for byte.
Deploys are made by hand from `main` via the manual GitHub Actions workflow (`.github/workflows/deploy.yml`), or with
`npm run deploy` as a fallback (Wrangler uses `CLOUDFLARE_API_TOKEN` from the environment or a `npx wrangler login`
session); CI (`.github/workflows/ci.yml`) tests every push to `main` and every pull request and never deploys
automatically. Treat a deploy as a release. Push only changes the owner asked for, with `npm test` passing.

## Commands

- `npm test`: Worker tests (Miniflare), the Turnstile guard test, the daily-cap tests, the agent-rules drift check
  and the reply renderer's golden tests. Nothing calls an AI provider. CI also sets `TURNSTILE_LIVE_SITEVERIFY=1`, which adds a
  check against the real Siteverify with Cloudflare's public test keys.
- `npm run build`: builds `src/` into `dist/` (the Worker, with the page and its files inside).
- `npm run deploy`: fallback local deploy command (Wrangler uses `CLOUDFLARE_API_TOKEN` from the environment or a
  `npx wrangler login` session). Prefer the manual **Deploy** workflow (`.github/workflows/deploy.yml`), which runs
  all checks first and verifies the deployed script byte for byte. Pushing to `main` never deploys automatically.

See README.md for the file map, and build.mjs for how the page and files are embedded in the Worker
(`__embed("NAME")`, `/*@embed …*/`). The source was recovered from the live Worker (version 240) on 27 November 2026,
which is why the page is one HTML file with everything inlined.

## Rules

- **Secrets** (API keys) live only on Cloudflare. Never put them in the repository, in `wrangler.jsonc` or in logs.
  Deploys keep them. `secrets.required` in `wrangler.jsonc` lists every one, so a deploy fails if one is missing;
  update that list when a secret is added or removed. The Turnstile widget is "Wind AI features" in the Cloudflare
  dashboard (Application security > Turnstile); its sitekey and `TURNSTILE_HOSTNAMES` are public and live in
  `wrangler.jsonc`.
- **No preview versions.** Preview links are off (`"preview_urls": false`). Don't run `wrangler versions upload`
  or turn preview links back on unless the owner asks.
- **`wrangler.jsonc` is the live configuration.** Its bindings, variables, compatibility date and observability
  mirror the live Worker; a change there changes the live site.
- **Language:** the interface and Wind's default language are English. Wind speaks Bengali only when the user
  asks for it.
- **Place:** the owner is in India, not Bangladesh. Never use Bangladesh or Dhaka as a default, a sample or an
  assumption.
- **Wind Bot** (the chess opponent) must stay exactly as expressive as it is: its face, moods and talk.
- After changing the reply renderer on purpose, update the golden file
  (`UPDATE_GOLDEN=1 node --test test/renderer.test.mjs`) and review the diff.
- **`overrides` in package.json** pin patched `undici` and `sharp` for the miniflare test tool. When wrangler or
  miniflare is updated, raise or remove them so they match what wrangler itself uses, then run `npm test`.

## Undoing a bad deploy

Roll back to the previous version (`npx wrangler rollback`, or Workers & Pages > assistant-api > Deployments in the
Cloudflare dashboard), then revert the commit on `main` so the next deploy doesn't bring it back.
