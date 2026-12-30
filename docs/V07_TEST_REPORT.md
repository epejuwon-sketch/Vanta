# VANTA v0.7 — Test Report

Date: 2026-12-30  
Branch: `main`  
Starting commit: `3d7a702`

## Commands Executed

| Command | Result |
|---|---|
| `npm run typecheck` (`tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.server.json`) | **PASS** (exit 0) |
| `VANTA_TEST_DATABASE_URL="postgresql://vanta_test:***@127.0.0.1:54329/vanta_test" npm test` (against ephemeral `postgres:16-alpine` container) | **PASS** — `70/70` tests, `18/18` suites, `0` failed, `0` skipped (`15.9s`) |
| `npm run build` (`vite build` + `tsc -p tsconfig.server.json`) | **PASS** (client built in `4.56s`, `351.47 kB` JS / `42.90 kB` CSS) |
| `npm audit --audit-level=moderate` | **PASS** — `found 0 vulnerabilities` |
| Secret pattern scan (`src scripts docs .env.example db`) | **PASS** — zero real secrets (only placeholder `<ephemeral_local_password>` in `docs/POSTGRES_OPERATIONS.md`) |

## Notable Issue Found & Resolved During Testing

- First run of `npm test` with `VANTA_TEST_DATABASE_URL` produced `68/70` pass, `2` fail because `tests/v07_scheduler_worker.test.ts` and `tests/postgres_durability.test.ts` both ran `DROP SCHEMA IF EXISTS public CASCADE` in parallel under `node:test`.
- Resolution: consolidated the PostgreSQL 16 v0.7 scheduler concurrency, `UNIQUE(job_id, scheduled_for)`, and `worker_heartbeats` upsert test into `tests/postgres_durability.test.ts` (matching the existing v0.3/v0.4 convention). Re-run passed `70/70` with `0` skips.

## Verification Classification

| Category | Status |
|---|---|
| Scheduler config validation, cron/IANA timezone math | **VERIFIED LOCALLY** |
| Idempotent schedule creation, pause/resume/cancel, `max_runs` | **VERIFIED LOCALLY** (SQLite) |
| Process restart persistence with pending scheduled work | **VERIFIED LOCALLY** (temp SQLite file) |
| Misfire policies (`skip_to_next`, `pause_and_alert`, `run_once_latest`) | **VERIFIED LOCALLY** (SQLite) |
| Retry exhaustion -> `dead_letter` -> kill-switch-gated requeue | **VERIFIED LOCALLY** (SQLite) |
| Policy / adult-authorizer gating & kill-switch non-dead-lettering | **VERIFIED LOCALLY** (SQLite) |
| DB outage tolerance, recovery & graceful draining shutdown | **VERIFIED LOCALLY** (SQLite) |
| HTTP API RBAC (`viewer` 403, `owner` 201) & truthful `hostedContinuousOperation: false` | **VERIFIED LOCALLY** (SQLite) |
| PG 16 migrations (`0001`–`0005`), default-deny RLS (30+ tables), concurrent dispatch (`FOR UPDATE`/advisory lock/`UNIQUE(job_id, scheduled_for)`), heartbeat upserts | **VERIFIED LOCALLY** (Docker `postgres:16-alpine`) |
| Hosted staging / hosted 24/7 worker | **BLOCKED** (no hosted infra configured) |
| Live Gemini / OpenAI / Anthropic / CARAVAN API | **BLOCKED** (no credentials configured; mock-tested only) |
