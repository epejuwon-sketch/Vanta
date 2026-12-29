# VANTA v0.2 — PostgreSQL Runtime & Durable Task Execution Plan

**Baseline:** `main` @ `6ed594d` (27 passing tests, 0 npm vulnerabilities)  
**Docker / PostgreSQL Test Engine:** Docker `29.10.0` with `postgres:16-alpine` available locally for real integration tests.

## 1. Direct SQLite Dependencies Found (Phase 1 Audit)

| Module | Direct SQLite Dependency | Action |
|---|---|---|
| `src/server/db/database.ts` | `node:sqlite` (`DatabaseSync`), `PRAGMA`, sync `BEGIN IMMEDIATE` | Replace with async `DatabaseAdapter` interface + `SqliteAdapter` & `PostgresAdapter`. |
| `src/server/db/migrations.ts` | `DatabaseSync`, FTS5 `memory_fts` | Keep for `SqliteAdapter`; add `0003_durable_task_leasing`; add separate `pgMigrations.ts` with `pg_advisory_lock` + checksum verification. |
| `src/server/db/seed.ts` | `INSERT OR IGNORE`, sync calls | Switch to `INSERT ... ON CONFLICT DO NOTHING`, async `DatabaseAdapter`, `db.toBool()`. |
| `src/server/auth/authService.ts` | `.raw.prepare`, integer booleans | Migrate to async `DatabaseAdapter` + `toBool`/`fromBool`. |
| `src/server/policy/policyEngine.ts` | `.raw.prepare`, integer booleans | Migrate to async `DatabaseAdapter`; keep kill switch reading durable DB state on every evaluation. |
| `src/server/ai/router.ts` | `.raw.prepare` for `usage_records` | Migrate to async `DatabaseAdapter`. |
| `src/server/agents/runner.ts` | `.raw.prepare` across CARAVAN/audit tables | Migrate to async `DatabaseAdapter`. |
| `src/server/engine/autonomyEngine.ts` | Sync claim `UPDATE tasks SET status = 'running'`, no lease/fence | Implement durable lease ownership, expiration, heartbeat, `fence_version`, PG `FOR UPDATE SKIP LOCKED`, external-effect reconciliation guard, and advisory-locked restart recovery. |
| `src/server/memory/memoryService.ts` | `memory_fts` (SQLite FTS5) | Branch cleanly by `db.dialect`: FTS5 on SQLite, `tsvector`/`plainto_tsquery` GIN search on PostgreSQL. |
| `src/server/integrations/vault.ts` | `.raw.prepare` | Migrate to async `DatabaseAdapter`. |
| `src/server/finance/financeService.ts` | `.raw.prepare`, numeric coercions | Migrate to async `DatabaseAdapter` + `Number()` coercion for PG `numeric`. |
| `src/server/audit.ts` | `.raw.prepare` | Migrate to async `DatabaseAdapter`. |
| `src/server/app.ts` & `src/server/index.ts` | Direct `db.raw.prepare`, sync route handlers | Migrate all routes to async `DatabaseAdapter` + pool stats in `/api/v1/health` + clean shutdown. |

## 2. Incompatibilities Found in Existing `db/migrations/postgres/0001_initial_schema.sql`

- Missing tables: `kill_switch_state`, `prospects`, `funding_opportunities`, `campaigns`, `outbound_idempotency`.
- Missing columns: `business_workspaces.{revenue_model_proposal,launch_readiness_json}`, `agents.{allowed_tools_json,denied_actions_json}`, `tasks.{lease_owner,lease_expires_at,lease_token,fence_version,last_heartbeat_at,failure_class,dead_lettered_at,external_effect_state}`.
- Column name drift (`*_json` suffixes vs un-suffixed names in `0001`).
- Missing RLS enablement on 18+ tables.
- Missing FK, partial lease-recovery, and full-text GIN indexes.
- Missing unique constraints on `task_steps(task_id, step_order)` and `budget_line_items(budget_id, category)`.

**Strategy:** Preserve `0001_initial_schema.sql` untouched and add additive, transactional, advisory-locked **`0002_runtime_parity_leasing_rls.sql`** so both fresh databases and any database that previously applied `0001` migrate safely without dropping data.
