# VANTA v0.5 Baseline Audit

Date: 2026-12-29
Repository: `/home/antigravity/epejuwon-sketch/Vanta`
Branch: `main` (ahead 5 from remote; no push performed)
Starting commit: `cc40c89` (`VANTA v0.4: live operations readiness and CARAVAN intelligence`)
Remote: `origin` → `https://github.com/epejuwon-sketch/Vanta.git`

## Baseline Checks Executed

- **Git status:** Clean working tree at `cc40c89`.
- **Runtime toolchain:** Node `v22.23.5`, npm `12.2.2`.
- **`npm run typecheck`:** Passed (0 errors).
- **`npm run build`:** Passed (Vite client `323.42 kB` / gzip `90.82 kB`; server `tsc`).
- **`npm audit`:** `found 0 vulnerabilities` (`@hono/node-server@2.2.0`, `zod@4.6.7`, `pg@8.23.1`).
- **Automated tests at v0.4 exit:** `50/50` passing including real `postgres:16-alpine` Docker parity tests.

## Gaps Identified Going Into v0.5

1. **No CI workflows (`.github/workflows/`):** Automated PR/push checks and secret scanning did not exist.
2. **`package.json` `audit:deps` swallowed errors:** Contained `|| true`, preventing non-zero failure on advisories.
3. **No explicit `VANTA_ENV=staging` profile:** Only `NODE_ENV=production` enforced fail-closed security invariants; staging could silently run with SQLite, insecure cookies, or ephemeral keys.
4. **No startup readiness report or live smoke CLIs:** Operators lacked a single categorized readiness check (`missing_configuration`, `invalid_configuration`, `configured_unverified`, `verified`, `operational_failure`) and zero-token CLI smoke commands.
5. **No truthful CI status feed:** Dashboard had no CI verification card honestly displaying `AWAITING_CONFIGURATION` when GitHub Actions API credentials are absent.
6. **`OverviewPage.tsx` LLM badge:** Still rendered `operational` when `liveLlmConfigured` was true even before live verification.
7. **External credentials & CARAVAN spec:** All AI, OAuth, hosted PostgreSQL, and CARAVAN API credentials remain unset, and no CARAVAN repo/API spec is attached in this workspace.
