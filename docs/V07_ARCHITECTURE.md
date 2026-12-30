# VANTA v0.7 — Architecture

## Objective

VANTA v0.7 introduces a **persistent scheduler** and a **managed autonomous worker runtime** built on top of the existing database abstraction (`SqliteAdapter` / `PostgresAdapter`), `AutonomyEngine`, `PolicyEngine`, and global kill switch.

> **Status notice:** All v0.7 capabilities run locally and are verified locally (SQLite and local Docker PostgreSQL 16). Hosted 24/7 continuous operation is **not active** until deployed to an authorised, monitored host with persistent PostgreSQL.

## Core Components

### 1. Configuration (`src/server/engine/schedulerConfig.ts`)
- `loadSchedulerConfig(env)` validates and bounds all runtime settings:
  - `VANTA_SCHEDULER_ENABLED` (default `true`)
  - `VANTA_WORKER_ENABLED` (default `true`)
  - `VANTA_WORKER_MAX_CONCURRENCY` (`1..16`, default `2`)
  - `VANTA_SCHEDULER_POLL_MS` (`500..300000`, default `5000`)
  - `VANTA_TASK_LEASE_MS` (`1000..600000`, default `30000`)
  - `VANTA_TASK_HEARTBEAT_MS` (`250..lease/2`, default `lease/3`)
  - `VANTA_WORKER_SHUTDOWN_TIMEOUT_MS` (`500..120000`, default `10000`)
  - `VANTA_JOB_MAX_EXECUTION_MS` (`1000..600000`, default `60000`)
  - `VANTA_SCHEDULER_MAX_RETRIES` (`0..10`, default `2`)
  - `VANTA_SCHEDULER_MISFIRE_POLICY` (`skip_to_next` | `run_once_latest` | `pause_and_alert`, default `skip_to_next`)
  - `VANTA_SCHEDULER_MISFIRE_GRACE_MS` (`5000..3600000`, default `120000`)
- Invalid booleans, out-of-range integers, or unknown misfire policies **fail closed** at startup.

### 2. Schema (`db/migrations/postgres/0005_v07_scheduler_worker.sql` & SQLite `0006_v07_scheduler_worker`)
Three additive tables (no destructive DDL, default-deny PostgreSQL RLS on all three):
- `scheduled_jobs`: persistent schedule definitions (`once`, `interval`, `recurring` cron subset with IANA timezone, misfire policy, `max_runs`, retry backoff, `idempotency_key UNIQUE`, status lifecycle `active | paused | completed | cancelled | dead_letter`).
- `scheduled_job_runs`: immutable execution history with `UNIQUE(job_id, scheduled_for)` guaranteeing duplicate-free slot claims across instances, plus `correlation_id`, `worker_id`, `task_id`, `duration_ms`, `attempt`, and truthful statuses (`claimed | running | completed | failed | skipped_misfire | blocked_kill_switch | blocked_policy | dead_letter`).
- `worker_heartbeats`: per-worker live state (`online | draining | offline | paused`), `active_jobs`, `max_concurrency`, `last_db_check_at`, `last_db_healthy`, and JSON runtime metrics snapshot.

### 3. Durable Scheduler (`src/server/engine/scheduler.ts`)
- Supports `once`, `interval` (`>= 10s`), and timezone-aware 5-field cron subset (`<min> <hour|*> * * <dow|*>`) computed via `Intl.DateTimeFormat`.
- Coordinates multi-instance dispatch with `db.withAdvisoryLock('vanta:scheduler_dispatch', ...)` **and** database-level `UNIQUE(job_id, scheduled_for)` slot claiming so overlapping ticks cannot double-dispatch.
- Applies safe misfire handling when `overdueMs > graceMs` (never bursts missed runs):
  - `skip_to_next`: logs `skipped_misfire`, advances to next future window.
  - `pause_and_alert`: logs `skipped_misfire`, pauses the job, creates a warning notification.
  - `run_once_latest`: executes once for the latest missed window, then advances to future slot.
- Routes every dispatched job strictly through `AutonomyEngine.submitCommand()` with deterministic `idempotencyKey = schedrun:<jobId>:<scheduledFor>` and a non-adult `operator` actor profile — scheduled jobs can **never** auto-approve legal, financial, or production-deployment gates.
- `KillSwitchError` pauses dispatch cleanly without incrementing `consecutive_failures` or dead-lettering jobs.
- Consecutive dispatch errors use exponential backoff (`retryBackoffSeconds * 2^(attempt-1)`, capped at `3600s`) until `consecutive_failures > max_retries`, then move to `dead_letter` with a critical notification.

### 4. Managed Worker Runtime (`src/server/engine/workerRuntime.ts`)
- Replaces the bare `engine.startWorker(2500)` interval with bounded concurrency (`maxConcurrency` backpressure), execution timeouts (`maxExecutionMs`), durable `worker_heartbeats` upserts (`ON CONFLICT (worker_id) DO UPDATE`), DB health checks before every tick (tolerates outages cleanly without crashing), startup expired-lease recovery, and graceful draining shutdown (`SIGTERM`/`SIGINT` waits for in-flight tasks up to `shutdownTimeoutMs`, then marks heartbeat `offline`).
- Syncs final task outcome (`completed | failed | blocked_policy | blocked_kill_switch`) and duration back into `scheduled_job_runs` when a queued scheduled task finishes executing.

### 5. Runtime Metrics (`src/server/engine/metrics.ts`)
In-process structured counters surfaced via `/api/v1/scheduler/overview` and worker heartbeats: `jobsScheduled`, `jobsClaimed`, `jobsCompleted`, `jobsFailed`, `jobsRetried`, `jobsEscalated`, `workerCrashes`, `leaseRecoveries`, `schedulerMisfires`, `policyDenials`.

### 6. HTTP API (`src/server/app.ts`) & UI (`src/client/pages/SchedulerPage.tsx`)
- `GET /api/v1/scheduler/overview`, `GET /api/v1/scheduler/jobs`, `GET /api/v1/scheduler/runs`
- `POST /api/v1/scheduler/jobs`, `POST /api/v1/scheduler/jobs/:id/{pause,resume,cancel,requeue}`, `POST /api/v1/scheduler/tick`
- All mutations enforce `requireRole(['owner', 'adult_authorizer', 'operator'])`; creation, resume, requeue, and manual ticks return `409` when the global kill switch is active.
- Arctic Aurora `SchedulerPage` truthfully distinguishes local vs hosted 24/7 operation and never renders green badges for stopped, paused, disabled, or failed states.
