# VANTA v0.2 — PostgreSQL & Durable Task Operations Guide

**Scope:** Local development (SQLite) and production PostgreSQL / Supabase deployment configuration.  
**Status:** PostgreSQL runtime adapter & durable leasing verified against real `postgres:16-alpine` (Docker). Cloud database hosting, PITR backups, and external integrations remain awaiting your infrastructure credentials.

---

## 1. Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `DB_DIALECT` | Auto (`postgres` if `DATABASE_URL` set, else `sqlite`) | Explicitly select `sqlite` or `postgres`. |
| `DATABASE_URL` | *(unset)* | PostgreSQL connection string (`postgres://` or `postgresql://`). Never expose to frontend. |
| `VANTA_DB_PATH` | `./data/vanta.sqlite` | Local SQLite file path (development only). |
| `PG_POOL_MAX` | `10` | Max pooled connections per VANTA instance (`1–200`). Size below database `max_connections` divided by instance count. |
| `PG_IDLE_TIMEOUT_MS` | `30000` | Close idle pooled connections after ms. |
| `PG_CONNECTION_TIMEOUT_MS` | `5000` | Fail fast when DB unreachable or pool exhausted. |
| `PG_STATEMENT_TIMEOUT_MS` | `15000` | Abort runaway SQL queries. |
| `PG_SSL` | `false` | Set `true` in production / Supabase / managed Postgres. |
| `PG_SSL_REJECT_UNAUTHORIZED` | `true` | Verify TLS server certificate (`false` only for self-signed dev certs). |
| `VANTA_WORKER_ID` | `vanta-<random>` | Unique identifier written to `tasks.lease_owner`. Set explicitly per container/replica. |
| `VANTA_TASK_LEASE_MS` | `30000` | Lease duration before an active task is eligible for recovery. |
| `VANTA_TASK_HEARTBEAT_MS` | `10000` | Lease renewal interval (must be ≤ half of `VANTA_TASK_LEASE_MS`). |
| `VANTA_MASTER_KEY` | *(required in prod)* | 32-byte hex string for AES-256-GCM integration credential vault. |
| `TRUST_PROXY` | `false` | Set `true` only behind a trusted reverse proxy that overwrites `X-Forwarded-For`. |

---

## 2. Database Migrations

Migrations live in `db/migrations/postgres/` and run automatically on startup when `DB_DIALECT=postgres`:

1. `0001_initial_schema.sql` — Base schema (users, sessions, agents, tasks, approvals, memory, finance, audit).
2. `0002_runtime_parity_leasing_rls.sql` — Additive parity patch: column renames (non-destructive), missing CARAVAN & `kill_switch_state` tables, durable leasing/fencing columns, FK/partial/GIN indexes, and default-deny **RLS enabled on all tables**.

### Safety guarantees in `pgMigrations.ts`
- Acquires distributed **`pg_advisory_lock`** (`vanta:pg:schema_migrations`) so concurrent instances never race migrations.
- Records SHA-256 **checksums** in `schema_migrations` and refuses to proceed if an already-applied migration file was modified.
- Executes each migration inside its own **`BEGIN ... COMMIT`** transaction (rolls back atomically on error).
- Runs schema compatibility verification confirming required tables and leasing columns exist before the server accepts traffic.

### Supabase Compatibility Notes
- **Row Level Security** is enabled on every `public` table with default-deny for `anon` / `authenticated` PostgREST roles.
- No `TO authenticated USING (true)` policies and no `SECURITY DEFINER` functions exist.
- Only narrow owner-scoped `SELECT` policies are created on `user_settings` and `notifications` (when the `authenticated` role exists), using `request.jwt.claim.sub`.
- Connect VANTA's Node server using the direct/pooled privileged backend connection string (`DATABASE_URL`) — never expose service-role keys or `DATABASE_URL` to browser code.

---

## 3. Durable Task Leasing, Fencing & Recovery

- **Atomic claiming:** PostgreSQL uses `SELECT ... FOR UPDATE SKIP LOCKED` inside a transaction to ensure multiple VANTA instances never claim the same queued task.
- **Fencing:** Every claim increments `tasks.fence_version` and rotates `tasks.lease_token`. Completion/failure writes require matching `status = 'running' AND lease_token = ? AND fence_version = ?`. A stale worker whose lease expired cannot overwrite a newer worker's result.
- **Heartbeats:** Active workers renew `lease_expires_at` every `VANTA_TASK_HEARTBEAT_MS`.
- **Restart recovery:** Before starting worker ticks, `AutonomyEngine.recoverExpiredLeases()` runs under distributed `pg_try_advisory_lock('vanta:lease_recovery')`:
  - If the **kill switch** is active → expired `running` tasks are cancelled (never re-queued).
  - If `external_effect_state` is `in_flight` or `unknown` → moved to `blocked` (`unknown_external_effect`) and escalated for human reconciliation (**never auto-retried**).
  - If `retry_count >= max_retries` → terminal `failed` (`dead_lettered_at` recorded).
  - Otherwise → `retry_count` incremented, `fence_version` bumped, re-queued with exponential backoff.

### Residual External Side-Effect Risk
Cancelling a local promise or losing a lease cannot recall an HTTP call already accepted by a remote API. Always pass provider idempotency keys where supported; for providers without idempotency keys, set `external_effect_state = 'unknown'` until reconciled manually.

---

## 4. Backup, Restore & Observability

- **Backups:** Enable automated daily snapshots + Point-in-Time Recovery (PITR) on managed PostgreSQL / Supabase. For self-hosted PostgreSQL:
  ```bash
  pg_dump --format=custom --no-owner --file=vanta_$(date +%Y%m%d).dump "$DATABASE_URL"
  ```
- **Restore (to a clean database, verify checksums & row counts before cutover):**
  ```bash
  pg_restore --clean --if-exists --no-owner --dbname="$TARGET_DATABASE_URL" vanta_YYYYMMDD.dump
  ```
- **Health Endpoint (`GET /api/v1/health`):** Returns HTTP `200` (`ok`) or `503` (`degraded`) with `database.dialect`, `database.healthy`, `database.pool` (`total`, `idle`, `waiting`), `autonomyWorker.workerId`, `autonomyWorker.leaseDurationMs`, and durable `killSwitchActive`.
- **Graceful Shutdown:** On `SIGTERM`/`SIGINT`, VANTA stops accepting new worker ticks, closes HTTP listener, and calls `await db.close()` to drain the pool cleanly.

---

## 5. Running Real PostgreSQL Integration Tests Locally

```bash
docker run -d --rm --name vanta-pg-test \
  -e POSTGRES_USER=vanta_test \
  -e POSTGRES_PASSWORD=<ephemeral_local_password> \
  -e POSTGRES_DB=vanta_test \
  -p 127.0.0.1:54329:5432 postgres:16-alpine

VANTA_TEST_DATABASE_URL="postgresql://vanta_test:<ephemeral_local_password>@127.0.0.1:54329/vanta_test" npm test
docker stop vanta-pg-test
```
