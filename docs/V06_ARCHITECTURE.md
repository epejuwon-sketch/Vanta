# VANTA v0.6 Architecture — Staging Activation & End-to-End Evidence

Last updated: 2026-12-29
Starting commit: `352745e`

## Changes in v0.6

1. **Immutable GitHub Action SHA Pinning**
   - Resolved via read-only `gh api` directly from upstream GitHub refs:
     - `actions/checkout@11d5960a326750d5838078e36cf38b85af677262` (`v4`)
     - `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020` (`v4`)
   - Applied to both `.github/workflows/ci.yml` and `.github/workflows/secret-scan.yml`.

2. **Explicit Staging Preflight Command (`scripts/staging-check.ts`, `npm run staging:check`)**
   - Evaluates 9 checks: `VANTA_ENV`, keyring/round-trip, hosted PostgreSQL/TLS/isolation, secure cookies, allowed origins, backup & restore drill evidence, Gemini API, CARAVAN read-only API, and GitHub Actions CI feed.
   - Emits exact statuses: `READY`, `CONFIGURATION_REQUIRED`, `INVALID_CONFIGURATION`, `SECURITY_BLOCKED`, `UNVERIFIED`.
   - Exit codes: `0` (`READY` only), `2` (`CONFIGURATION_REQUIRED`), `1` (`INVALID_CONFIGURATION` or `SECURITY_BLOCKED`).
   - Refuses to treat `VANTA_BACKUP_PROVIDER`/`VANTA_BACKUP_SCHEDULE` as verified without `VANTA_LAST_RESTORE_DRILL_AT`.

3. **Truthful Backup & Restore Readiness (`src/server/staging.ts`)**
   - Updated `buildStartupReadinessReport()` so `database_backup` stays `configured_unverified` until `VANTA_LAST_RESTORE_DRILL_AT` is recorded, and `stagingReady` requires **every** required check to be `verified`.

4. **End-to-End Autonomy Verification Suite (`tests/v06_staging_e2e.test.ts`)**
   - Verifies full `OBJECTIVE → PLAN → DELEGATE → POLICY CHECK → EXECUTE → VERIFY → RECORD → REPORT` lifecycle, operational memory update, provider outage fallback, duplicate task suppression, permission denial, worker restart lease recovery, uncertain external side-effect block, kill-switch halt, and database outage detection.
   - Verifies immutable 40-char Action SHA pinning and all 5 `staging:check` status categories.

5. **StatusBadge & Dashboard Audit**
   - Audited `src/client/components/StatusBadge.tsx`, `OverviewPage.tsx`, and `IntegrationsPage.tsx`: unverified/unconfigured/planned services never render emerald green success indicators.
