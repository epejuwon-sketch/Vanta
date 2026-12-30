# VANTA v0.7 Baseline Audit

Date: 2026-12-30
Repository: `/home/antigravity/epejuwon-sketch/Vanta`
Branch: `main`
Starting commit: `3d7a702` (`VANTA v0.6: first live staging activation and end-to-end evidence`)

## Confirmed Baseline

- **Working tree:** Clean at `3d7a702` (`ahead 7` from `origin/main`; no push performed).
- **Typecheck:** Passed (0 errors across client and server tsconfigs).
- **Reusable infrastructure already operational locally:**
  - `DatabaseAdapter` abstraction (`SqliteAdapter` WAL + `PostgresAdapter` `pg@8.23.1` with `withAdvisoryLock`, transactions, pooling).
  - Additive versioned migrations: SQLite `0001`–`0005`, PostgreSQL `0001`–`0004` (default-deny RLS on all 27+ tables).
  - `AutonomyEngine`: atomic `FOR UPDATE SKIP LOCKED` leasing, fencing tokens, heartbeats, restart recovery (`recoverExpiredLeases`), uncertain `external_effect_state` retry blocking, dead-lettering, idempotency keys.
  - `PolicyEngine`: independent fail-closed checks, durable `kill_switch_state`, adult-authorizer gating, budget caps, `denied_actions_json` checks.
  - Structured redacted JSON logger (`src/server/logger.ts`).
  - Arctic Aurora React 19 UI shell (`App.tsx`, `StatusBadge.tsx`, 9 existing pages).

## Architectural Gaps Targeted in v0.7

1. **No persisted schedules:** Only an in-process `setInterval` polled already-queued tasks (`autonomyEngine.ts`). Restarting the server lost any notion of recurring, interval, or future one-time schedules.
2. **No misfire policy:** Downtime could cause missed work to either be forgotten or fire blindly without policy control.
3. **No durable worker heartbeat table:** Operators could not inspect active workers, last heartbeat, bounded concurrency limits, or graceful draining state in the database.
4. **No explicit scheduler/worker configuration profile:** Concurrency, shutdown timeout, max execution duration, and misfire policy lacked centralized fail-closed validation.
5. **No dedicated Scheduler & Worker Operations UI:** No page existed to create, pause, resume, cancel, inspect, or safely requeue scheduled jobs or inspect the dead-letter queue.

## External Boundaries Confirmed Unchanged

- Hosted staging PostgreSQL/Supabase, remote GitHub CI runs, Gemini live key, CARAVAN API spec/token, and isolated headless browser worker remain **not configured** in this environment. v0.7 builds and verifies the durable scheduler and worker architecture locally only.
