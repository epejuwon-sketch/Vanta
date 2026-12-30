import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
import type { AutonomyMode, PublicUser, TaskPriority } from '../../shared/types.js';
import type { PolicyEngine } from '../policy/policyEngine.js';
import { KillSwitchError, type AutonomyEngine } from './autonomyEngine.js';
import type { MisfirePolicy, SchedulerRuntimeConfig } from './schedulerConfig.js';
import type { RuntimeMetrics } from './metrics.js';
import { createNotification, recordAuditEvent } from '../audit.js';
import { logEvent } from '../logger.js';

export type ScheduleType = 'once' | 'interval' | 'recurring';
export type ScheduledJobStatus = 'active' | 'paused' | 'completed' | 'cancelled' | 'dead_letter';

export interface ScheduledJobRecord {
  id: string;
  workspaceId: string;
  name: string;
  command: string;
  mode: AutonomyMode;
  priority: TaskPriority;
  scheduleType: ScheduleType;
  intervalSeconds: number | null;
  cronExpr: string | null;
  timezone: string;
  misfirePolicy: MisfirePolicy;
  status: ScheduledJobStatus;
  nextRunAt: string | null;
  lastRunAt: string | null;
  runCount: number;
  maxRuns: number | null;
  consecutiveFailures: number;
  maxRetries: number;
  retryBackoffSeconds: number;
  idempotencyKey: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledJobRunRecord {
  id: string;
  jobId: string;
  taskId: string | null;
  correlationId: string;
  workerId: string | null;
  scheduledFor: string;
  status: string;
  attempt: number;
  durationMs: number | null;
  errorSummary: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

interface JobRow {
  id: string;
  workspace_id: string;
  name: string;
  command: string;
  mode: AutonomyMode;
  priority: TaskPriority;
  schedule_type: ScheduleType;
  interval_seconds: unknown;
  cron_expr: string | null;
  timezone: string;
  misfire_policy: MisfirePolicy;
  status: ScheduledJobStatus;
  next_run_at: unknown;
  last_run_at: unknown;
  run_count: unknown;
  max_runs: unknown;
  consecutive_failures: unknown;
  max_retries: unknown;
  retry_backoff_seconds: unknown;
  idempotency_key: string;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

interface RunRow {
  id: string;
  job_id: string;
  task_id: string | null;
  correlation_id: string;
  worker_id: string | null;
  scheduled_for: unknown;
  status: string;
  attempt: unknown;
  duration_ms: unknown;
  error_summary: string | null;
  started_at: unknown;
  finished_at: unknown;
  created_at: unknown;
}

export function validateTimezone(tz: string): string {
  const clean = tz.trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: clean });
    return clean;
  } catch {
    throw new Error(`Invalid IANA timezone '${tz}'.`);
  }
}

function getTzParts(date: Date, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number; weekday: number } {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  });
  const map = new Map(dtf.formatToParts(date).map((p) => [p.type, p.value]));
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(map.get('year')),
    month: Number(map.get('month')),
    day: Number(map.get('day')),
    hour: Number(map.get('hour')),
    minute: Number(map.get('minute')),
    weekday: wdMap[map.get('weekday') ?? 'Sun'] ?? 0,
  };
}

/**
 * Supports standard 5-field cron subset (`min hour * * *` or `min hour * * dow`
 * or `min * * * *`) evaluated in the job's IANA timezone without external dependencies.
 */
export function validateCronExpr(expr: string): { minute: number; hour: number | null; dow: number | null } {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5 || parts[2] !== '*' || parts[3] !== '*') {
    throw new Error(`Unsupported cron expression '${expr}'. Use '<min> <hour|*> * * <dow|*>'.`);
  }
  const minute = Number(parts[0]);
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new Error(`Invalid cron minute '${parts[0]}'. Expected 0-59.`);
  }
  let hour: number | null = null;
  if (parts[1] !== '*') {
    hour = Number(parts[1]);
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
      throw new Error(`Invalid cron hour '${parts[1]}'. Expected 0-23 or '*'.`);
    }
  }
  let dow: number | null = null;
  if (parts[4] !== '*') {
    dow = Number(parts[4]);
    if (!Number.isInteger(dow) || dow < 0 || dow > 6) {
      throw new Error(`Invalid cron day-of-week '${parts[4]}'. Expected 0-6 (Sun=0) or '*'.`);
    }
  }
  return { minute, hour, dow };
}

export function computeNextRunAt(options: {
  scheduleType: ScheduleType;
  fromMs: number;
  intervalSeconds?: number | null;
  cronExpr?: string | null;
  timezone: string;
}): string | null {
  if (options.scheduleType === 'once') {
    return null;
  }
  if (options.scheduleType === 'interval') {
    const sec = options.intervalSeconds ?? 0;
    if (!Number.isInteger(sec) || sec < 10) {
      throw new Error('intervalSeconds must be an integer >= 10.');
    }
    return new Date(options.fromMs + sec * 1000).toISOString();
  }
  if (!options.cronExpr) {
    throw new Error('cronExpr is required for recurring schedules.');
  }
  const parsed = validateCronExpr(options.cronExpr);
  // Advance minute-by-minute (up to 8 days max) in target IANA timezone
  const startMin = Math.floor(options.fromMs / 60_000) * 60_000 + 60_000;
  for (let i = 0; i < 60 * 24 * 8; i++) {
    const candidate = new Date(startMin + i * 60_000);
    const p = getTzParts(candidate, options.timezone);
    if (p.minute !== parsed.minute) continue;
    if (parsed.hour !== null && p.hour !== parsed.hour) continue;
    if (parsed.dow !== null && p.weekday !== parsed.dow) continue;
    return candidate.toISOString();
  }
  throw new Error(`Unable to compute next execution slot for cron '${options.cronExpr}'.`);
}

export interface CreateScheduleInput {
  workspaceId?: string;
  name: string;
  command: string;
  mode: AutonomyMode;
  priority?: TaskPriority;
  scheduleType: ScheduleType;
  runAt?: string | null;
  intervalSeconds?: number | null;
  cronExpr?: string | null;
  timezone?: string;
  misfirePolicy?: MisfirePolicy;
  maxRuns?: number | null;
  maxRetries?: number;
  retryBackoffSeconds?: number;
  idempotencyKey?: string;
  createdBy: string;
}

export class DurableScheduler {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly policy: PolicyEngine,
    private readonly engine: AutonomyEngine,
    private readonly config: SchedulerRuntimeConfig,
    private readonly metrics: RuntimeMetrics,
  ) {}

  private mapJob(r: JobRow): ScheduledJobRecord {
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      name: r.name,
      command: r.command,
      mode: r.mode,
      priority: r.priority,
      scheduleType: r.schedule_type,
      intervalSeconds: r.interval_seconds === null || r.interval_seconds === undefined ? null : this.db.toNum(r.interval_seconds),
      cronExpr: r.cron_expr,
      timezone: r.timezone,
      misfirePolicy: r.misfire_policy,
      status: r.status,
      nextRunAt: this.db.toIso(r.next_run_at),
      lastRunAt: this.db.toIso(r.last_run_at),
      runCount: this.db.toNum(r.run_count),
      maxRuns: r.max_runs === null || r.max_runs === undefined ? null : this.db.toNum(r.max_runs),
      consecutiveFailures: this.db.toNum(r.consecutive_failures),
      maxRetries: this.db.toNum(r.max_retries),
      retryBackoffSeconds: this.db.toNum(r.retry_backoff_seconds),
      idempotencyKey: r.idempotency_key,
      createdBy: r.created_by,
      createdAt: this.db.toIso(r.created_at) ?? nowIso(),
      updatedAt: this.db.toIso(r.updated_at) ?? nowIso(),
    };
  }

  private mapRun(r: RunRow): ScheduledJobRunRecord {
    return {
      id: r.id,
      jobId: r.job_id,
      taskId: r.task_id,
      correlationId: r.correlation_id,
      workerId: r.worker_id,
      scheduledFor: this.db.toIso(r.scheduled_for) ?? nowIso(),
      status: r.status,
      attempt: this.db.toNum(r.attempt),
      durationMs: r.duration_ms === null || r.duration_ms === undefined ? null : this.db.toNum(r.duration_ms),
      errorSummary: r.error_summary,
      startedAt: this.db.toIso(r.started_at),
      finishedAt: this.db.toIso(r.finished_at),
      createdAt: this.db.toIso(r.created_at) ?? nowIso(),
    };
  }

  public async listJobs(): Promise<ScheduledJobRecord[]> {
    const rows = await this.db.query<JobRow>('SELECT * FROM scheduled_jobs ORDER BY created_at DESC LIMIT 200');
    return rows.map((r) => this.mapJob(r));
  }

  public async getJob(id: string): Promise<ScheduledJobRecord | null> {
    const row = await this.db.queryOne<JobRow>('SELECT * FROM scheduled_jobs WHERE id = ?', [id]);
    return row ? this.mapJob(row) : null;
  }

  public async listRuns(jobId?: string, limit = 100): Promise<ScheduledJobRunRecord[]> {
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = jobId
      ? await this.db.query<RunRow>(
          'SELECT * FROM scheduled_job_runs WHERE job_id = ? ORDER BY created_at DESC LIMIT ?',
          [jobId, safeLimit],
        )
      : await this.db.query<RunRow>(
          'SELECT * FROM scheduled_job_runs ORDER BY created_at DESC LIMIT ?',
          [safeLimit],
        );
    return rows.map((r) => this.mapRun(r));
  }

  public async createJob(input: CreateScheduleInput): Promise<{ job: ScheduledJobRecord; duplicate: boolean }> {
    const tz = validateTimezone(input.timezone ?? 'UTC');
    const misfirePolicy = input.misfirePolicy ?? this.config.defaultMisfirePolicy;
    const maxRetries = Math.min(10, Math.max(0, input.maxRetries ?? this.config.defaultMaxRetries));
    const retryBackoffSeconds = Math.min(3600, Math.max(5, input.retryBackoffSeconds ?? 60));
    const idempotencyKey = input.idempotencyKey?.trim() || `sched:${input.createdBy}:${input.name.trim().toLowerCase()}:${input.scheduleType}:${input.cronExpr ?? input.intervalSeconds ?? input.runAt ?? ''}`;

    const existing = await this.db.queryOne<JobRow>('SELECT * FROM scheduled_jobs WHERE idempotency_key = ?', [idempotencyKey]);
    if (existing) {
      return { job: this.mapJob(existing), duplicate: true };
    }

    let nextRunAt: string | null;
    if (input.scheduleType === 'once') {
      if (!input.runAt) throw new Error('runAt ISO timestamp is required for one-time schedules.');
      const d = new Date(input.runAt);
      if (Number.isNaN(d.getTime())) throw new Error('runAt must be a valid ISO timestamp.');
      nextRunAt = d.toISOString();
    } else if (input.scheduleType === 'interval') {
      nextRunAt = computeNextRunAt({
        scheduleType: 'interval',
        fromMs: Date.now(),
        intervalSeconds: input.intervalSeconds,
        timezone: tz,
      });
    } else {
      nextRunAt = computeNextRunAt({
        scheduleType: 'recurring',
        fromMs: Date.now(),
        cronExpr: input.cronExpr,
        timezone: tz,
      });
    }

    const id = uid();
    const ts = nowIso();
    try {
      await this.db.execute(
        `INSERT INTO scheduled_jobs (
           id, workspace_id, name, command, mode, priority, schedule_type,
           interval_seconds, cron_expr, timezone, misfire_policy, status,
           next_run_at, run_count, max_runs, consecutive_failures, max_retries,
           retry_backoff_seconds, idempotency_key, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, ?, 0, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.workspaceId ?? 'caravan',
          input.name.trim().slice(0, 140),
          input.command.trim(),
          input.mode,
          input.priority ?? 'medium',
          input.scheduleType,
          input.intervalSeconds ?? null,
          input.cronExpr ?? null,
          tz,
          misfirePolicy,
          nextRunAt,
          input.maxRuns ?? null,
          maxRetries,
          retryBackoffSeconds,
          idempotencyKey,
          input.createdBy,
          ts,
          ts,
        ],
      );
    } catch (err) {
      const race = await this.db.queryOne<JobRow>('SELECT * FROM scheduled_jobs WHERE idempotency_key = ?', [idempotencyKey]);
      if (race) return { job: this.mapJob(race), duplicate: true };
      throw err;
    }

    this.metrics.inc('jobsScheduled');
    await recordAuditEvent(this.db, {
      actorId: input.createdBy,
      actorType: 'user',
      action: 'scheduler.job_created',
      resourceType: 'scheduled_job',
      resourceId: id,
      outcome: 'success',
      metadata: { scheduleType: input.scheduleType, timezone: tz, misfirePolicy, nextRunAt },
    });
    logEvent('info', 'scheduler.job_created', { jobId: id, scheduleType: input.scheduleType, nextRunAt });
    return { job: (await this.getJob(id))!, duplicate: false };
  }

  public async pauseJob(id: string, actorId: string): Promise<ScheduledJobRecord> {
    const job = await this.getJob(id);
    if (!job) throw new Error('Scheduled job not found.');
    if (job.status === 'cancelled' || job.status === 'completed') {
      throw new Error(`Cannot pause job in terminal status '${job.status}'.`);
    }
    await this.db.execute("UPDATE scheduled_jobs SET status = 'paused', updated_at = ? WHERE id = ?", [nowIso(), id]);
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'scheduler.job_paused',
      resourceType: 'scheduled_job',
      resourceId: id,
      outcome: 'success',
    });
    return (await this.getJob(id))!;
  }

  public async resumeJob(id: string, actorId: string): Promise<ScheduledJobRecord> {
    const job = await this.getJob(id);
    if (!job) throw new Error('Scheduled job not found.');
    if (job.status !== 'paused') {
      throw new Error(`Only paused jobs can be resumed (current status: '${job.status}').`);
    }
    let nextRunAt = job.nextRunAt;
    if (job.scheduleType !== 'once' && (!nextRunAt || new Date(nextRunAt).getTime() <= Date.now())) {
      nextRunAt = computeNextRunAt({
        scheduleType: job.scheduleType,
        fromMs: Date.now(),
        intervalSeconds: job.intervalSeconds,
        cronExpr: job.cronExpr,
        timezone: job.timezone,
      });
    }
    await this.db.execute(
      "UPDATE scheduled_jobs SET status = 'active', next_run_at = ?, updated_at = ? WHERE id = ?",
      [nextRunAt, nowIso(), id],
    );
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'scheduler.job_resumed',
      resourceType: 'scheduled_job',
      resourceId: id,
      outcome: 'success',
      metadata: { nextRunAt },
    });
    return (await this.getJob(id))!;
  }

  public async cancelJob(id: string, actorId: string): Promise<ScheduledJobRecord> {
    const job = await this.getJob(id);
    if (!job) throw new Error('Scheduled job not found.');
    if (job.status === 'completed' || job.status === 'cancelled') {
      return job;
    }
    await this.db.execute(
      "UPDATE scheduled_jobs SET status = 'cancelled', next_run_at = NULL, updated_at = ? WHERE id = ?",
      [nowIso(), id],
    );
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'scheduler.job_cancelled',
      resourceType: 'scheduled_job',
      resourceId: id,
      outcome: 'success',
    });
    return (await this.getJob(id))!;
  }

  public async requeueDeadLetterJob(id: string, actorId: string): Promise<ScheduledJobRecord> {
    if ((await this.policy.getKillSwitchState()).active) {
      throw new Error('Cannot requeue dead-letter job while global emergency kill switch is active.');
    }
    const job = await this.getJob(id);
    if (!job) throw new Error('Scheduled job not found.');
    if (job.status !== 'dead_letter') {
      throw new Error(`Only dead_letter jobs can be requeued (current status: '${job.status}').`);
    }
    const nextRunAt = new Date().toISOString();
    await this.db.execute(
      `UPDATE scheduled_jobs
       SET status = 'active', consecutive_failures = 0, next_run_at = ?, updated_at = ?
       WHERE id = ? AND status = 'dead_letter'`,
      [nextRunAt, nowIso(), id],
    );
    this.metrics.inc('jobsRetried');
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'scheduler.job_requeued',
      resourceType: 'scheduled_job',
      resourceId: id,
      outcome: 'success',
      metadata: { nextRunAt },
    });
    return (await this.getJob(id))!;
  }

  /**
   * Dispatches all due scheduled jobs safely under a distributed advisory lock.
   * Respects global kill switch, misfire policies, max_runs, unique run slots, and AutonomyEngine policy gates.
   */
  public async dispatchDueJobs(
    workerId: string,
    maxBatch: number,
    options?: { systemUser?: PublicUser },
  ): Promise<{ lockAcquired: boolean; dispatched: number; skippedMisfires: number; blockedByKillSwitch: boolean }> {
    const empty = { lockAcquired: false, dispatched: 0, skippedMisfires: 0, blockedByKillSwitch: false };
    if (!this.config.schedulerEnabled) return empty;

    const locked = await this.db.withAdvisoryLock('vanta:scheduler_dispatch', async () => {
      if ((await this.policy.getKillSwitchState()).active) {
        return { lockAcquired: true, dispatched: 0, skippedMisfires: 0, blockedByKillSwitch: true };
      }

      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      const dueRows = await this.db.query<JobRow>(
        `SELECT * FROM scheduled_jobs
         WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC
         LIMIT ?`,
        [now, Math.max(1, maxBatch)],
      );

      let dispatched = 0;
      let skippedMisfires = 0;

      for (const row of dueRows) {
        const job = this.mapJob(row);
        const scheduledFor = job.nextRunAt!;
        const overdueMs = nowMs - new Date(scheduledFor).getTime();
        const graceMs =
          job.scheduleType === 'interval' && job.intervalSeconds
            ? Math.max(this.config.misfireGraceMs, job.intervalSeconds * 2000)
            : this.config.misfireGraceMs;

        // Safe misfire handling: never fire a burst of missed executions!
        if (overdueMs > graceMs && job.scheduleType !== 'once') {
          const nextSlot = computeNextRunAt({
            scheduleType: job.scheduleType,
            fromMs: nowMs,
            intervalSeconds: job.intervalSeconds,
            cronExpr: job.cronExpr,
            timezone: job.timezone,
          });
          this.metrics.inc('schedulerMisfires');

          if (job.misfirePolicy === 'skip_to_next') {
            await this.recordRunSafe({
              jobId: job.id,
              taskId: null,
              correlationId: uid(),
              workerId,
              scheduledFor,
              status: 'skipped_misfire',
              attempt: 1,
              durationMs: 0,
              errorSummary: `Missed window (${Math.round(overdueMs / 1000)}s overdue); skipped to ${nextSlot}.`,
              startedAt: now,
              finishedAt: now,
            });
            await this.db.execute(
              'UPDATE scheduled_jobs SET next_run_at = ?, updated_at = ? WHERE id = ?',
              [nextSlot, nowIso(), job.id],
            );
            skippedMisfires += 1;
            logEvent('warn', 'scheduler.misfire_skipped', { jobId: job.id, scheduledFor, nextSlot });
            continue;
          }

          if (job.misfirePolicy === 'pause_and_alert') {
            await this.recordRunSafe({
              jobId: job.id,
              taskId: null,
              correlationId: uid(),
              workerId,
              scheduledFor,
              status: 'skipped_misfire',
              attempt: 1,
              durationMs: 0,
              errorSummary: `Missed window (${Math.round(overdueMs / 1000)}s overdue); job paused for operator review.`,
              startedAt: now,
              finishedAt: now,
            });
            await this.db.execute(
              "UPDATE scheduled_jobs SET status = 'paused', next_run_at = ?, updated_at = ? WHERE id = ?",
              [nextSlot, nowIso(), job.id],
            );
            await createNotification(this.db, {
              severity: 'warning',
              title: `Scheduled Job Paused (Misfire): ${job.name}`,
              message: `Job missed its window by ${Math.round(overdueMs / 1000)}s and was paused by misfire policy.`,
            });
            skippedMisfires += 1;
            continue;
          }
          // `run_once_latest`: execute ONCE for latest window, then advance to future slot below
        }

        const correlationId = uid();
        const runId = await this.claimRunSlot(job.id, scheduledFor, correlationId, workerId);
        if (!runId) continue; // Already claimed/dispatched by another instance!

        this.metrics.inc('jobsClaimed');
        const startedAt = nowIso();
        const startMs = Date.now();

        const actorUser: PublicUser = options?.systemUser ?? {
          id: job.createdBy,
          email: 'scheduler@vanta.local',
          displayName: 'VANTA Scheduler',
          role: 'operator',
          isAdultAuthorizer: false,
          createdAt: job.createdAt,
          lastLoginAt: null,
        };

        try {
          const timeoutPromise = new Promise<never>((_, reject) => {
            const t = setTimeout(() => reject(new Error(`Execution timed out after ${this.config.maxExecutionMs}ms.`)), this.config.maxExecutionMs);
            t.unref?.();
          });

          const submitted = await Promise.race([
            this.engine.submitCommand({
              command: job.command,
              mode: job.mode,
              priority: job.priority,
              workspaceId: job.workspaceId,
              idempotencyKey: `schedrun:${job.id}:${scheduledFor}`,
              user: actorUser,
            }),
            timeoutPromise,
          ]);

          const durationMs = Date.now() - startMs;
          const finishedAt = nowIso();
          const taskStatus = submitted.task.status;
          const runStatus =
            taskStatus === 'completed'
              ? 'completed'
              : taskStatus === 'queued' || taskStatus === 'running'
                ? 'claimed'
                : taskStatus === 'awaiting_approval' || taskStatus === 'blocked'
                  ? 'blocked_policy'
                  : 'failed';

          await this.db.execute(
            `UPDATE scheduled_job_runs
             SET task_id = ?, status = ?, duration_ms = ?, error_summary = ?, finished_at = ?
             WHERE id = ?`,
            [
              submitted.task.id,
              runStatus,
              durationMs,
              submitted.task.errorMessage,
              runStatus === 'claimed' ? null : finishedAt,
              runId,
            ],
          );

          const nextRunCount = job.runCount + 1;
          const reachedMax = job.maxRuns !== null && nextRunCount >= job.maxRuns;
          const computedNext =
            job.scheduleType === 'once' || reachedMax
              ? null
              : computeNextRunAt({
                  scheduleType: job.scheduleType,
                  fromMs: Date.now(),
                  intervalSeconds: job.intervalSeconds,
                  cronExpr: job.cronExpr,
                  timezone: job.timezone,
                });

          const nextJobStatus: ScheduledJobStatus =
            job.scheduleType === 'once' || reachedMax ? 'completed' : 'active';

          if (runStatus === 'blocked_policy') {
            this.metrics.inc('policyDenials');
            this.metrics.inc('jobsEscalated');
          } else if (runStatus === 'completed') {
            this.metrics.inc('jobsCompleted');
          } else if (runStatus === 'failed') {
            this.metrics.inc('jobsFailed');
          }

          await this.db.execute(
            `UPDATE scheduled_jobs
             SET status = ?, last_run_at = ?, next_run_at = ?, run_count = ?,
                 consecutive_failures = ?, updated_at = ?
             WHERE id = ?`,
            [
              nextJobStatus,
              startedAt,
              computedNext,
              nextRunCount,
              runStatus === 'failed' ? job.consecutiveFailures + 1 : 0,
              finishedAt,
              job.id,
            ],
          );

          logEvent('info', 'scheduler.job_dispatched', {
            jobId: job.id,
            runId,
            correlationId,
            taskId: submitted.task.id,
            status: runStatus,
            durationMs,
          });
          dispatched += 1;
        } catch (err) {
          const durationMs = Date.now() - startMs;
          const finishedAt = nowIso();
          const msg = (err as Error).message || 'Scheduled execution failed';

          // Never increment failure counters or dead-letter jobs paused by the global kill switch.
          if (err instanceof KillSwitchError) {
            await this.db.execute(
              `UPDATE scheduled_job_runs
               SET status = 'blocked_kill_switch', duration_ms = ?, error_summary = ?, finished_at = ?
               WHERE id = ?`,
              [durationMs, msg.slice(0, 500), finishedAt, runId],
            );
            this.metrics.inc('policyDenials');
            logEvent('warn', 'scheduler.job_blocked_kill_switch', {
              jobId: job.id,
              runId,
              correlationId,
            });
            return { lockAcquired: true, dispatched, skippedMisfires, blockedByKillSwitch: true };
          }

          const failures = job.consecutiveFailures + 1;
          const exhausted = failures > job.maxRetries;

          this.metrics.inc(exhausted ? 'jobsFailed' : 'jobsRetried');

          await this.db.execute(
            `UPDATE scheduled_job_runs
             SET status = ?, duration_ms = ?, error_summary = ?, attempt = ?, finished_at = ?
             WHERE id = ?`,
            [exhausted ? 'dead_letter' : 'failed', durationMs, msg.slice(0, 500), failures, finishedAt, runId],
          );

          const retryAt = exhausted
            ? null
            : new Date(Date.now() + Math.min(3600, job.retryBackoffSeconds * 2 ** (failures - 1)) * 1000).toISOString();

          await this.db.execute(
            `UPDATE scheduled_jobs
             SET status = ?, consecutive_failures = ?, last_run_at = ?, next_run_at = ?, updated_at = ?
             WHERE id = ?`,
            [exhausted ? 'dead_letter' : 'active', failures, startedAt, retryAt, finishedAt, job.id],
          );

          if (exhausted) {
            await createNotification(this.db, {
              severity: 'critical',
              title: `Scheduled Job Dead-Lettered: ${job.name}`,
              message: `Job failed ${failures} consecutive time(s) and moved to dead_letter queue: ${msg.slice(0, 140)}`,
            });
          }
          logEvent('error', 'scheduler.job_failed', {
            jobId: job.id,
            runId,
            correlationId,
            failures,
            exhausted,
            error: msg,
          });
        }
      }

      return { lockAcquired: true, dispatched, skippedMisfires, blockedByKillSwitch: false };
    });

    return locked.acquired && locked.result ? locked.result : empty;
  }

  private async claimRunSlot(
    jobId: string,
    scheduledFor: string,
    correlationId: string,
    workerId: string,
  ): Promise<string | null> {
    const id = uid();
    const ts = nowIso();
    try {
      await this.db.execute(
        `INSERT INTO scheduled_job_runs (
           id, job_id, correlation_id, worker_id, scheduled_for, status, attempt, started_at, created_at
         ) VALUES (?, ?, ?, ?, ?, 'running', 1, ?, ?)`,
        [id, jobId, correlationId, workerId, scheduledFor, ts, ts],
      );
      return id;
    } catch {
      // Unique constraint (job_id, scheduled_for) guarantees duplicate-free dispatch across workers
      return null;
    }
  }

  private async recordRunSafe(entry: {
    jobId: string;
    taskId: string | null;
    correlationId: string;
    workerId: string;
    scheduledFor: string;
    status: string;
    attempt: number;
    durationMs: number;
    errorSummary: string;
    startedAt: string;
    finishedAt: string;
  }): Promise<void> {
    try {
      await this.db.execute(
        `INSERT INTO scheduled_job_runs (
           id, job_id, task_id, correlation_id, worker_id, scheduled_for, status,
           attempt, duration_ms, error_summary, started_at, finished_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uid(),
          entry.jobId,
          entry.taskId,
          entry.correlationId,
          entry.workerId,
          entry.scheduledFor,
          entry.status,
          entry.attempt,
          entry.durationMs,
          entry.errorSummary,
          entry.startedAt,
          entry.finishedAt,
          entry.finishedAt,
        ],
      );
    } catch {
      // Duplicate misfire slot already recorded by another worker
    }
  }
}
