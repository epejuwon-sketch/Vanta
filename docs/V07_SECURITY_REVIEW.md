# VANTA v0.7 — Security Review

## Scope

Security review of the new v0.7 persistent scheduler, worker runtime, schema migration (`0005_v07_scheduler_worker.sql` / SQLite `0006_v07_scheduler_worker`), HTTP routes, and Scheduler UI.

## Controls Verified

1. **No Policy or Adult-Gate Bypass**
   - `DurableScheduler` routes every due job exclusively through `AutonomyEngine.submitCommand()` using an `operator` actor with `isAdultAuthorizer: false`.
   - Scheduled jobs attempting restricted actions (e.g., financial transfers) are blocked (`blocked_policy`) by `PolicyEngine` and never auto-approved.
2. **Global Kill Switch Enforcement**
   - Checked durably via `policy.getKillSwitchState()` before every dispatch, worker tick, job creation, resume, and dead-letter requeue.
   - `KillSwitchError` halts execution cleanly without incrementing `consecutive_failures` or dead-lettering paused jobs.
3. **RBAC & CSRF**
   - All mutating `/api/v1/scheduler/*` routes enforce `requireRole(['owner', 'adult_authorizer', 'operator'])`.
   - `viewer` role can inspect `/scheduler/overview` and `/scheduler/runs` read-only, and receives `403` on mutations.
   - All routes inherit `securityHeadersMiddleware`, `rateLimitMiddleware`, `csrfOriginMiddleware`, and `requireAuth`.
4. **PostgreSQL Row-Level Security (RLS)**
   - `scheduled_jobs`, `scheduled_job_runs`, and `worker_heartbeats` all enable default-deny `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` in `0005_v07_scheduler_worker.sql`.
5. **Duplicate & Race Protection**
   - Schedule creation uses unique `idempotency_key`.
   - Slot dispatch uses both PostgreSQL advisory lock (`vanta:scheduler_dispatch`) and database `UNIQUE(job_id, scheduled_for)`.
   - Task execution preserves `FOR UPDATE SKIP LOCKED`, `lease_token`, and `fence_version` fencing checks.
6. **Secret Redaction & Truthful Telemetry**
   - Structured logs pass through `src/server/logger.ts` redaction; no credentials, tokens, or encryption keys are stored in `scheduled_jobs`, `scheduled_job_runs`, or `worker_heartbeats`.
   - Dashboard explicitly marks `hostedContinuousOperation: false` and displays truthful status badges.
7. **Fail-Closed Configuration**
   - `loadSchedulerConfig()` throws on invalid booleans, out-of-range concurrency/timeouts, invalid `heartbeatIntervalMs >= leaseDurationMs / 2`, or unknown misfire policies.

## Known Residual Risks (Non-Blocking for Local v0.7)

- **In-process metrics reset on restart:** `RuntimeMetrics` counters live in memory per process (persisted snapshots are stored on `worker_heartbeats.metrics_json`, but historical time-series aggregation requires a hosted metrics backend before production).
- **Single-process local runtime:** Continuous 24/7 execution requires deploying to a supervised host with persistent PostgreSQL and external alerting.
- **No cron day-of-month/month field support yet:** Cron validation intentionally accepts `<min> <hour|*> * * <dow|*>` and fails closed on unsupported expressions.
- **Prompt injection defense:** Scheduled commands pass through `inspectUntrustedText()` inside `AutonomyEngine.submitCommand()`, and external provider outputs remain sanitized.
