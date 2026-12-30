# VANTA v0.7 — Scheduler Operations Runbook

## Overview

This runbook explains how to configure, inspect, pause, resume, cancel, and safely recover persistent scheduled jobs in VANTA.

> **Important:** Do not enable production autonomy until hosted PostgreSQL, backups, monitoring, alerts, and authorised credentials are verified.

## Creating Schedules

Schedules can be created from the **Scheduler** dashboard page or `POST /api/v1/scheduler/jobs` (requires `owner`, `adult_authorizer`, or `operator` role; blocked with `409` while the kill switch is active):

- **`once`**: requires `runAt` (ISO-8601 timestamp). Transitions to `completed` after one dispatch.
- **`interval`**: requires `intervalSeconds` (`10..604800`).
- **`recurring`**: requires `cronExpr` (`<min> <hour|*> * * <dow|*>`) and an IANA `timezone` (e.g., `Africa/Lagos`, `UTC`).

Supply an explicit `idempotencyKey` from automated clients to ensure duplicate-free creation.

## Misfire Policies (Downtime Protection)

When a recurring or interval job is overdue by more than `misfireGraceMs` (or `intervalSeconds * 2000` for interval jobs, whichever is larger), VANTA **never fires a burst of missed executions**:

- `skip_to_next` *(recommended default)*: records a `skipped_misfire` run and advances `next_run_at` to the next future slot.
- `pause_and_alert`: records a `skipped_misfire` run, pauses the job, and creates a warning notification for operator review.
- `run_once_latest`: executes once for the most recent window, then advances `next_run_at` to the next future slot.

## Dead-Letter Review & Requeue

When a scheduled dispatch fails consecutively more than `max_retries` times:

1. Job status transitions to `dead_letter`, `next_run_at` is cleared, and a critical notification is created.
2. Inspect the latest run in **Scheduler -> Execution & Dead-Letter History** (check `errorSummary` and `correlationId`).
3. Verify the underlying cause is resolved (and that no uncertain external side effect occurred).
4. Ensure the global kill switch is inactive, then click **Requeue** (`POST /api/v1/scheduler/jobs/:id/requeue`). This resets `consecutive_failures = 0` and schedules the job immediately.

## Emergency Stop Interaction

- Activating the global kill switch immediately halts scheduler dispatches, resumes, dead-letter requeues, and manual ticks.
- Jobs interrupted by the kill switch record `blocked_kill_switch` and do **not** increment `consecutive_failures` or move to `dead_letter`.
- Only an `owner` or `adult_authorizer` can reactivate execution from the **Control** page.
