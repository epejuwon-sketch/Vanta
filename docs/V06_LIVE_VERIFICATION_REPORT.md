# VANTA v0.6 Live Verification Evidence Report

Date: 2026-12-29

This report strictly separates executed live evidence from local, mocked, and blocked checks. **Nothing is claimed as live-verified without direct runtime evidence.**

| Target | Result Status | Exact Evidence |
|---|---|---|
| GitHub Actions CI (`origin/main`) | **BLOCKED** | Local `main` is ahead 6 commits from `origin/main` (`dcaabc5`). Zero workflow runs exist on GitHub yet. Push requires explicit human authorisation. |
| Workflow YAML Syntax | **VERIFIED LOCALLY** | Ruby `YAML.load_file` returned `YAML_VALID` for both `ci.yml` and `secret-scan.yml`. Action SHAs pinned to verified 40-char commits. |
| `npm run staging:check` | **VERIFIED LOCALLY** (`SECURITY_BLOCKED`) | Exit `1`: 8 items `CONFIGURATION_REQUIRED`, `Secure Cookies` `SECURITY_BLOCKED`. Zero secrets printed. |
| Local SQLite (`node:sqlite` WAL) | **LIVE VERIFIED** (local runtime) | Migrations `0001`–`0005`, FTS5, diagnostics, E2E autonomy & recovery verified. |
| PostgreSQL 16 (`postgres:16-alpine` Docker) | **VERIFIED LOCALLY** | All 4 advisory-locked migrations, RLS on `27+` tables, checksum drift detection, key rotation, OAuth replay, leasing/fencing & multi-instance safety verified. *(Ephemeral local container — NOT hosted staging.)* |
| Hosted Staging PostgreSQL / Supabase | **BLOCKED** / **REQUIRES AUTHORISED CONFIGURATION** | `DATABASE_URL` unset. No hosted staging project provisioned. |
| Backup & Restore Drill | **BLOCKED** / **REQUIRES AUTHORISED CONFIGURATION** | `VANTA_BACKUP_PROVIDER`, `VANTA_BACKUP_SCHEDULE`, and `VANTA_LAST_RESTORE_DRILL_AT` unset. |
| Google Gemini (`npm run smoke:gemini`) | **BLOCKED** | Exit `2`: `BLOCKED — GEMINI_API_KEY not configured`. Adapter and retry logic remain **MOCK TESTED**. |
| CARAVAN API (`npm run smoke:caravan`) | **BLOCKED** | Exit `2`: `BLOCKED — CARAVAN_API_BASE_URL and/or CARAVAN_API_TOKEN not configured`. Confirmed via `gh repo list epejuwon-sketch` that no CARAVAN repository exists on the connected account. Connector & Zod layer remain **MOCK TESTED**. |
| OAuth Providers (Gmail, Calendar, Google Ads, Meta Ads, GitHub) | **MOCK TESTED** / **REQUIRES AUTHORISED CONFIGURATION** | Official read-only scopes & PKCE/replay protection tested with mocked token endpoints; client secrets unset. |
| GitHub Local Read-Only Repo Inspection | **VERIFIED LOCALLY** | Operational against local Vanta workspace. |
