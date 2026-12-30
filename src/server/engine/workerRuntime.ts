import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, parseJsonField } from '../db/types.js';
import type { PolicyEngine } from '../policy/policyEngine.js';
import type { AutonomyEngine } from './autonomyEngine.js';
import type { DurableScheduler } from './scheduler.js';
import type { SchedulerRuntimeConfig } from './schedulerConfig.js';
import type { RuntimeMetrics } from './metrics.js';
import { logEvent } from '../logger.js';

export interface WorkerHeartbeatRecord {
  workerId: string;
  status: 'online' | 'draining' | 'offline' | 'paused';
  activeJobs: number;
  maxConcurrency: number;
  lastHeartbeatAt: string;
  lastDbCheckAt: string | null;
  lastDbHealthy: boolean;
  metrics: Record<string, unknown>;
  startedAt: string;
  updatedAt: string;
}

/**
 * Managed autonomous worker runtime with bounded concurrency, backpressure,
 * durable heartbeats, DB outage tolerance, lease recovery, and graceful shutdown.
 * NEVER bypasses AutonomyEngine or PolicyEngine.
 */
export class WorkerRuntime {
  private pollTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private running = false;
  private draining = false;
  private activeJobs = 0;
  private lastDbHealthy = true;
  private lastDbCheckAt: string | null = null;
  private readonly startedAt = nowIso();
  private inFlight = new Set<Promise<void>>();

  constructor(
    private readonly db: DatabaseAdapter,
    private readonly policy: PolicyEngine,
    private readonly engine: AutonomyEngine,
    private readonly scheduler: DurableScheduler,
    private readonly config: SchedulerRuntimeConfig,
    private readonly metrics: RuntimeMetrics,
    public readonly workerId: string,
  ) {}

  public isRunning(): boolean {
    return this.running && !this.draining;
  }

  public isDraining(): boolean {
    return this.draining;
  }

  public getActiveJobCount(): number {
    return this.activeJobs;
  }

  public getLastDbStatus(): { healthy: boolean; checkedAt: string | null } {
    return { healthy: this.lastDbHealthy, checkedAt: this.lastDbCheckAt };
  }

  public async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.draining = false;

    if (this.config.workerEnabled) {
      try {
        const rec = await this.engine.recoverExpiredLeases();
        if (rec.requeued + rec.deadLettered + rec.blockedUnknownEffect + rec.cancelledForKillSwitch > 0) {
          this.metrics.inc('leaseRecoveries', rec.requeued + rec.deadLettered + rec.blockedUnknownEffect + rec.cancelledForKillSwitch);
        }
      } catch (err) {
        logEvent('warn', 'worker.startup_recovery_deferred', { workerId: this.workerId, error: (err as Error).message });
      }
    }

    await this.writeHeartbeat('online');

    this.heartbeatTimer = setInterval(() => {
      void this.writeHeartbeat(this.draining ? 'draining' : 'online');
    }, this.config.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();

    this.pollTimer = setInterval(() => {
      void this.tick();
    }, this.config.pollIntervalMs);
    this.pollTimer.unref?.();

    logEvent('info', 'worker.runtime_started', {
      workerId: this.workerId,
      schedulerEnabled: this.config.schedulerEnabled,
      workerEnabled: this.config.workerEnabled,
      maxConcurrency: this.config.maxConcurrency,
    });
  }

  public async tick(): Promise<{ scheduledDispatched: number; tasksProcessed: number }> {
    if (this.draining) return { scheduledDispatched: 0, tasksProcessed: 0 };

    const dbOk = await this.checkDatabase();
    if (!dbOk) {
      return { scheduledDispatched: 0, tasksProcessed: 0 };
    }

    const ks = await this.policy.getKillSwitchState();
    if (ks.active) {
      await this.writeHeartbeat('paused');
      return { scheduledDispatched: 0, tasksProcessed: 0 };
    }

    const capacity = this.config.maxConcurrency - this.activeJobs;
    if (capacity <= 0) {
      // Backpressure: do not claim more work than concurrency budget allows
      return { scheduledDispatched: 0, tasksProcessed: 0 };
    }

    let scheduledDispatched = 0;
    let tasksProcessed = 0;

    if (this.config.schedulerEnabled) {
      const dispatch = await this.scheduler.dispatchDueJobs(this.workerId, capacity);
      scheduledDispatched = dispatch.dispatched;
    }

    if (this.config.workerEnabled) {
      const remaining = this.config.maxConcurrency - this.activeJobs;
      if (remaining > 0) {
        const leases = await this.engine.claimNextQueuedTasks(remaining);
        for (const lease of leases) {
          this.activeJobs += 1;
          this.metrics.inc('jobsClaimed');
          const taskPromise = (async () => {
            const startedAtMs = Date.now();
            try {
              const timeout = new Promise<never>((_, reject) => {
                const t = setTimeout(() => reject(new Error(`Task execution timed out after ${this.config.maxExecutionMs}ms.`)), this.config.maxExecutionMs);
                t.unref?.();
              });
              const result = await Promise.race([this.engine.executeClaimedTask(lease), timeout]);
              const durationMs = Date.now() - startedAtMs;
              const finalRunStatus =
                result.status === 'completed'
                  ? 'completed'
                  : result.status === 'blocked' || result.status === 'awaiting_approval'
                    ? 'blocked_policy'
                    : result.status === 'cancelled'
                      ? 'blocked_kill_switch'
                      : 'failed';
              if (finalRunStatus === 'completed') {
                this.metrics.inc('jobsCompleted');
              } else if (finalRunStatus === 'blocked_policy') {
                this.metrics.inc('policyDenials');
              } else if (finalRunStatus === 'failed') {
                this.metrics.inc('jobsFailed');
              }
              await this.syncScheduledRunResult(lease.taskId, finalRunStatus, durationMs, result.errorMessage);
            } catch (err) {
              const durationMs = Date.now() - startedAtMs;
              this.metrics.inc('workerCrashes');
              await this.syncScheduledRunResult(lease.taskId, 'failed', durationMs, (err as Error).message);
              logEvent('error', 'worker.task_execution_error', {
                workerId: this.workerId,
                taskId: lease.taskId,
                error: (err as Error).message,
              });
            } finally {
              this.activeJobs = Math.max(0, this.activeJobs - 1);
            }
          })();
          this.inFlight.add(taskPromise);
          void taskPromise.finally(() => this.inFlight.delete(taskPromise));
          tasksProcessed += 1;
        }
      }
    }

    await this.writeHeartbeat('online');
    return { scheduledDispatched, tasksProcessed };
  }

  public async shutdown(): Promise<void> {
    if (!this.running && !this.draining) return;
    this.draining = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    await this.writeHeartbeat('draining');
    if (this.inFlight.size > 0) {
      const drain = Promise.allSettled(Array.from(this.inFlight));
      const timeout = new Promise<void>((resolve) => {
        const t = setTimeout(resolve, this.config.shutdownTimeoutMs);
        t.unref?.();
      });
      await Promise.race([drain, timeout]);
    }

    this.running = false;
    await this.writeHeartbeat('offline');
    logEvent('info', 'worker.runtime_stopped', { workerId: this.workerId, remainingInFlight: this.inFlight.size });
  }

  public async listWorkerHeartbeats(): Promise<WorkerHeartbeatRecord[]> {
    const rows = await this.db.query<{
      worker_id: string;
      status: WorkerHeartbeatRecord['status'];
      active_jobs: unknown;
      max_concurrency: unknown;
      last_heartbeat_at: unknown;
      last_db_check_at: unknown;
      last_db_healthy: unknown;
      metrics_json: unknown;
      started_at: unknown;
      updated_at: unknown;
    }>('SELECT * FROM worker_heartbeats ORDER BY last_heartbeat_at DESC LIMIT 50');

    return rows.map((r) => ({
      workerId: r.worker_id,
      status: r.status,
      activeJobs: this.db.toNum(r.active_jobs),
      maxConcurrency: this.db.toNum(r.max_concurrency),
      lastHeartbeatAt: this.db.toIso(r.last_heartbeat_at) ?? nowIso(),
      lastDbCheckAt: this.db.toIso(r.last_db_check_at),
      lastDbHealthy: this.db.fromBool(r.last_db_healthy),
      metrics: parseJsonField<Record<string, unknown>>(r.metrics_json, {}),
      startedAt: this.db.toIso(r.started_at) ?? nowIso(),
      updatedAt: this.db.toIso(r.updated_at) ?? nowIso(),
    }));
  }

  private async checkDatabase(): Promise<boolean> {
    const ok = await this.db.isHealthy();
    this.lastDbHealthy = ok;
    this.lastDbCheckAt = nowIso();
    return ok;
  }

  private async writeHeartbeat(status: WorkerHeartbeatRecord['status']): Promise<void> {
    try {
      const ts = nowIso();
      await this.db.execute(
        `INSERT INTO worker_heartbeats (
           worker_id, status, active_jobs, max_concurrency, last_heartbeat_at,
           last_db_check_at, last_db_healthy, metrics_json, started_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (worker_id) DO UPDATE SET
           status = EXCLUDED.status,
           active_jobs = EXCLUDED.active_jobs,
           max_concurrency = EXCLUDED.max_concurrency,
           last_heartbeat_at = EXCLUDED.last_heartbeat_at,
           last_db_check_at = EXCLUDED.last_db_check_at,
           last_db_healthy = EXCLUDED.last_db_healthy,
           metrics_json = EXCLUDED.metrics_json,
           updated_at = EXCLUDED.updated_at`,
        [
          this.workerId,
          status,
          this.activeJobs,
          this.config.maxConcurrency,
          ts,
          this.lastDbCheckAt ?? ts,
          this.db.toBool(this.lastDbHealthy),
          JSON.stringify(this.metrics.snapshot()),
          this.startedAt,
          ts,
        ],
      );
    } catch {
      this.lastDbHealthy = false;
    }
  }

  private async syncScheduledRunResult(
    taskId: string,
    status: 'completed' | 'failed' | 'blocked_policy' | 'blocked_kill_switch',
    durationMs: number,
    errorSummary: string | null,
  ): Promise<void> {
    try {
      await this.db.execute(
        `UPDATE scheduled_job_runs
         SET status = ?, duration_ms = ?, error_summary = ?, finished_at = ?
         WHERE task_id = ? AND status IN ('claimed', 'running')`,
        [status, Math.max(0, Math.round(durationMs)), errorSummary ? errorSummary.slice(0, 500) : null, nowIso(), taskId],
      );
    } catch {
      // Non-fatal: task state in `tasks` table remains authoritative
    }
  }
}
