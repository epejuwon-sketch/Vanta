# VANTA v0.7 — Worker Recovery Runbook

## Worker Lifecycle

1. **Startup (`workerRuntime.start()`)**
   - Runs `engine.recoverExpiredLeases()` to safely inspect tasks left in `running` state from a prior crash.
   - Records an initial `worker_heartbeats` row with `status = 'online'`.
   - Starts background poll (`VANTA_SCHEDULER_POLL_MS`) and heartbeat (`VANTA_TASK_HEARTBEAT_MS`) timers with `.unref()`.
2. **Tick (`workerRuntime.tick()`)**
   - Verifies database connectivity (`db.isHealthy()`). On outage, marks `lastDbHealthy = false` and returns safely without crashing.
   - Checks durable `kill_switch_state.active`. When active, records `status = 'paused'` and performs no claims or dispatches.
   - Enforces backpressure (`maxConcurrency - activeJobs`). If saturated, skips claiming new work.
   - Dispatches due schedules via `DurableScheduler.dispatchDueJobs()` and claims queued tasks via `AutonomyEngine.claimNextQueuedTasks()`.
   - Wraps each task in a bounded `maxExecutionMs` timeout and syncs final outcomes to `scheduled_job_runs`.
3. **Graceful Shutdown (`SIGTERM` / `SIGINT`)**
   - Stops accepting new work and sets heartbeat `status = 'draining'`.
   - Awaits in-flight tasks up to `VANTA_WORKER_SHUTDOWN_TIMEOUT_MS`.
   - Marks heartbeat `status = 'offline'` before closing the database pool.

## Expired Lease Recovery Matrix

| Previous Task State | Recovery Action |
|---|---|
| Global kill switch active | Cancelled safely (`cancelledForKillSwitch`); never resumed. |
| `external_effect_state` is `in_flight` or `unknown` | Marked `blocked` (`blockedUnknownEffect`); **never** auto-retried to prevent duplicate external side effects. |
| `retry_count >= max_retries` | Dead-lettered (`deadLettered`). |
| Otherwise (safe internal/idempotent task) | Requeued for retry (`requeued`) with incremented attempt counter and auditable recovery event. |

## Database Outage Behaviour

- If PostgreSQL or SQLite becomes unreachable, the worker stops dispatching/claiming and records `lastDbHealthy = false`.
- Existing leases expire naturally on the server side; once the database returns, subsequent ticks resume automatically without needing a manual process restart.
- Verify no stale `draining` or `offline` worker holds active leases using `GET /api/v1/scheduler/overview` and `GET /api/v1/diagnostics/database`.

## Stale Worker Protection

Every task claim issues a unique `lease_token` and increments `fence_version`. Any late write from a crashed or slow worker whose lease was reassigned is rejected by fenced `WHERE id = ? AND lease_token = ? AND fence_version = ?` updates.
