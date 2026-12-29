# VANTA v0.5 Architecture — CI, Staging Readiness & Verification

Last updated: 2026-12-29
Starting commit: `cc40c89`

## Components Added

1. **GitHub Actions CI & Secret Scan Workflows**
   - [`.github/workflows/ci.yml`](file:///home/antigravity/epejuwon-sketch/Vanta/.github/workflows/ci.yml): runs on `push` (`main`), `pull_request` (`main`), and `workflow_dispatch`; `permissions: { contents: read }`; concurrency cancellation; `persist-credentials: false`; Node 22 + npm cache; `npm ci --ignore-scripts`; real `postgres:16-alpine` service with `pg_isready` health check; `typecheck`, full `npm test`, `npm run build`, and `npm audit --audit-level=moderate`. No auto-deploy.
   - [`.github/workflows/secret-scan.yml`](file:///home/antigravity/epejuwon-sketch/Vanta/.github/workflows/secret-scan.yml): zero third-party scanner actions; fails on tracked `.env`/`.sqlite`/key files and high-confidence secret patterns.

2. **Staging Configuration Validator & Startup Readiness Report (`src/server/staging.ts`)**
   - Explicit `VANTA_ENV` (`development`, `test`, `staging`, `production`).
   - Enforces fail-closed security invariants in both `staging` and `production`: PostgreSQL required, strict TLS (`PG_SSL=true`, `PG_SSL_REJECT_UNAUTHORIZED=true`), secure cookies (`VANTA_COOKIE_SECURE=true`), non-wildcard HTTPS origins, no ephemeral keys, keyring self-test round-trip, and `VANTA_PROD_HOST_DENYLIST` isolation guard.
   - `buildStartupReadinessReport()` classifies every check into `missing_configuration`, `invalid_configuration`, `configured_unverified`, `verified`, or `operational_failure`.

3. **Hosted PostgreSQL TLS Enforcement (`src/server/db/factory.ts`)**
   - Rejects non-TLS PostgreSQL URLs in `staging`/`production` unless `VANTA_ALLOW_INSECURE_LOCAL_DB=true` for explicit localhost testing.

4. **Truthful GitHub Actions CI Status Service (`src/server/integrations/ciStatus.ts`)**
   - Returns `awaiting_configuration` when `GITHUB_REPO` or `GITHUB_CI_READ_TOKEN` is unset (never invents workflow runs).
   - Uses read-only `GET /repos/<owner>/<repo>/actions/runs?per_page=10` with `redirect: 'error'` and timeout when configured.

5. **Minimal Live Smoke CLIs**
   - `scripts/smoke-gemini.ts` (`npm run smoke:gemini`): zero-token metadata check; exits `2` with `BLOCKED — GEMINI_API_KEY not configured` when missing.
   - `scripts/smoke-caravan.ts` (`npm run smoke:caravan`): strictly `GET`-only with Zod validation; exits `2` with `BLOCKED` when missing.

6. **Dashboard & API Upgrades**
   - Added `GET /api/v1/diagnostics/ci` and `GET /api/v1/diagnostics/readiness` (read-only; remain accessible during kill switch for incident response; zero secrets returned).
   - Upgraded `IntegrationsPage.tsx` with the **Staging & CI Verification** card and recovery metrics in **Database Diagnostics**.
   - Fixed `OverviewPage.tsx` so the External LLM badge reads `operational` only when a provider is actually live-verified.
   - Added bounded single transient retry (5xx/timeout only; never 401/403/429) in `AIRouter.verifyProviderLive()`.
