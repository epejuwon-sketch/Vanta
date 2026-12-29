import crypto from 'node:crypto';
import type { DatabaseAdapter, QueryExecutor } from '../db/types.js';
import { nowIso, parseJsonField, uid } from '../db/types.js';
import type {
  AgentId,
  ApprovalRecord,
  AutonomyMode,
  PublicUser,
  TaskPriority,
  TaskRecord,
  TaskStatus,
  TaskStepRecord,
} from '../../shared/types.js';
import type { PolicyEngine } from '../policy/policyEngine.js';
import type { AIRouter } from '../ai/router.js';
import type { AgentRunner } from '../agents/runner.js';
import { inspectUntrustedText } from '../policy/promptGuard.js';
import { createNotification, recordAuditEvent, recordExecutionLog } from '../audit.js';
import { logEvent } from '../logger.js';

export interface AutonomyEngineOptions {
  workerId?: string;
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
}

export interface TaskLease {
  taskId: string;
  workerId: string;
  leaseToken: string;
  fenceVersion: number;
  leaseExpiresAt: string;
}

export interface RecoveryReport {
  lockAcquired: boolean;
  inspected: number;
  requeued: number;
  deadLettered: number;
  blockedUnknownEffect: number;
  cancelledForKillSwitch: number;
}

interface TaskRow {
  id: string;
  workspace_id: string;
  objective: string;
  description: string;
  priority: TaskPriority;
  mode: AutonomyMode;
  assigned_agent_id: AgentId;
  status: TaskStatus;
  required_permissions_json: unknown;
  dependencies_json: unknown;
  action_type: string;
  risk_tier: TaskRecord['riskTier'];
  idempotency_key: string;
  retry_count: unknown;
  max_retries: unknown;
  next_retry_at: unknown;
  deadline_at: unknown;
  estimated_cost_ngn: unknown;
  planner_provider: string;
  classification: TaskRecord['classification'];
  verification_status: TaskRecord['verificationStatus'];
  evidence_summary: string | null;
  final_outcome: string | null;
  error_message: string | null;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
  lease_owner: string | null;
  lease_expires_at: unknown;
  lease_token: string | null;
  fence_version: unknown;
  last_heartbeat_at: unknown;
  failure_class: string | null;
  dead_lettered_at: unknown;
  external_effect_state: 'none' | 'in_flight' | 'unknown' | 'confirmed';
}

interface StepRow {
  id: string;
  task_id: string;
  step_order: unknown;
  title: string;
  agent_id: AgentId;
  action_type: string;
  status: TaskStatus;
  risk_tier: TaskStepRecord['riskTier'];
  input_json: unknown;
  output_json: unknown;
  evidence_summary: string | null;
  started_at: unknown;
  completed_at: unknown;
}

interface ApprovalRow {
  id: string;
  task_id: string | null;
  workspace_id: string;
  requested_by_agent_id: AgentId | 'core';
  action_type: string;
  title: string;
  summary: string;
  risk_tier: ApprovalRecord['riskTier'];
  requires_adult_authorizer: unknown;
  estimated_cost_ngn: unknown;
  payload_json: unknown;
  status: ApprovalRecord['status'];
  decision_reason: string | null;
  decided_by: string | null;
  decided_at: unknown;
  created_at: unknown;
}

export class PolicyBlockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyBlockError';
  }
}

export class KillSwitchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KillSwitchError';
  }
}

export class LeaseLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LeaseLostError';
  }
}

const RISK_ORDER: Record<TaskRecord['riskTier'], number> = { low: 1, medium: 2, high: 3, critical: 4 };

export class AutonomyEngine {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  public lastTickAt: string | null = null;
  public readonly workerId: string;
  public readonly leaseDurationMs: number;
  public readonly heartbeatIntervalMs: number;

  constructor(
    private readonly db: DatabaseAdapter,
    private readonly policyEngine: PolicyEngine,
    private readonly aiRouter: AIRouter,
    private readonly agentRunner: AgentRunner,
    options?: AutonomyEngineOptions,
  ) {
    this.workerId = options?.workerId ?? `vanta-${crypto.randomUUID().slice(0, 8)}`;
    this.leaseDurationMs = options?.leaseDurationMs ?? 30_000;
    this.heartbeatIntervalMs = options?.heartbeatIntervalMs ?? Math.max(500, Math.floor(this.leaseDurationMs / 3));
  }

  private mapTask(r: TaskRow, steps?: TaskStepRecord[]): TaskRecord {
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      objective: r.objective,
      description: r.description,
      priority: r.priority,
      mode: r.mode,
      assignedAgentId: r.assigned_agent_id,
      status: r.status,
      requiredPermissions: parseJsonField<string[]>(r.required_permissions_json, []),
      dependencies: parseJsonField<string[]>(r.dependencies_json, []),
      actionType: r.action_type,
      riskTier: r.risk_tier,
      idempotencyKey: r.idempotency_key,
      retryCount: this.db.toNum(r.retry_count),
      maxRetries: this.db.toNum(r.max_retries),
      nextRetryAt: this.db.toIso(r.next_retry_at),
      deadlineAt: this.db.toIso(r.deadline_at),
      estimatedCostNgn: this.db.toNum(r.estimated_cost_ngn),
      plannerProvider: r.planner_provider,
      classification: r.classification,
      verificationStatus: r.verification_status,
      evidenceSummary: r.evidence_summary,
      finalOutcome: r.final_outcome,
      errorMessage: r.error_message,
      createdBy: r.created_by,
      createdAt: this.db.toIso(r.created_at) ?? nowIso(),
      updatedAt: this.db.toIso(r.updated_at) ?? nowIso(),
      steps,
    };
  }

  private mapStep(r: StepRow): TaskStepRecord {
    return {
      id: r.id,
      taskId: r.task_id,
      stepOrder: this.db.toNum(r.step_order),
      title: r.title,
      agentId: r.agent_id,
      actionType: r.action_type,
      status: r.status,
      riskTier: r.risk_tier,
      inputJson: typeof r.input_json === 'string' ? r.input_json : JSON.stringify(r.input_json ?? {}),
      outputJson: r.output_json === null || r.output_json === undefined
        ? null
        : typeof r.output_json === 'string'
          ? r.output_json
          : JSON.stringify(r.output_json),
      evidenceSummary: r.evidence_summary,
      startedAt: this.db.toIso(r.started_at),
      completedAt: this.db.toIso(r.completed_at),
    };
  }

  private mapApproval(r: ApprovalRow): ApprovalRecord {
    return {
      id: r.id,
      taskId: r.task_id,
      workspaceId: r.workspace_id,
      requestedByAgentId: r.requested_by_agent_id,
      actionType: r.action_type,
      title: r.title,
      summary: r.summary,
      riskTier: r.risk_tier,
      requiresAdultAuthorizer: this.db.fromBool(r.requires_adult_authorizer),
      estimatedCostNgn: this.db.toNum(r.estimated_cost_ngn),
      payloadJson: typeof r.payload_json === 'string' ? r.payload_json : JSON.stringify(r.payload_json ?? {}),
      status: r.status,
      decisionReason: r.decision_reason,
      decidedBy: r.decided_by,
      decidedAt: this.db.toIso(r.decided_at),
      createdAt: this.db.toIso(r.created_at) ?? nowIso(),
    };
  }

  public startWorker(intervalMs = 2000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.processNextTick().catch((err) => {
        logEvent('error', 'autonomy.worker_error', { error: (err as Error).message });
      });
    }, intervalMs);
    this.timer.unref?.();
    logEvent('info', 'autonomy.worker_started', { intervalMs, workerId: this.workerId });
  }

  public stopWorker(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logEvent('info', 'autonomy.worker_stopped', { workerId: this.workerId });
    }
  }

  public isRunning(): boolean {
    return this.timer !== null;
  }

  /**
   * Startup / periodic recovery of expired task leases.
   * Uses a distributed advisory lock so multiple instances never race recovery.
   */
  public async recoverExpiredLeases(): Promise<RecoveryReport> {
    const empty: RecoveryReport = {
      lockAcquired: false,
      inspected: 0,
      requeued: 0,
      deadLettered: 0,
      blockedUnknownEffect: 0,
      cancelledForKillSwitch: 0,
    };

    const outcome = await this.db.withAdvisoryLock('vanta:lease_recovery', async () => {
      const report: RecoveryReport = { ...empty, lockAcquired: true };
      const now = nowIso();
      const killSwitch = await this.policyEngine.getKillSwitchState();

      const expired = await this.db.query<TaskRow>(
        `SELECT * FROM tasks
         WHERE status = 'running'
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        [now],
      );
      report.inspected = expired.length;

      for (const task of expired) {
        const retryCount = this.db.toNum(task.retry_count);
        const maxRetries = this.db.toNum(task.max_retries);
        const currentFence = this.db.toNum(task.fence_version);
        const nextFence = currentFence + 1;
        const ts = nowIso();

        if (killSwitch.active) {
          const res = await this.db.execute(
            `UPDATE tasks
             SET status = 'cancelled',
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_expires_at = NULL,
                 fence_version = ?,
                 failure_class = 'kill_switch',
                 error_message = ?,
                 updated_at = ?
             WHERE id = ? AND status = 'running' AND fence_version = ?`,
            [nextFence, `Expired lease cancelled because kill switch is active: ${killSwitch.reason ?? 'unspecified'}.`, ts, task.id, currentFence],
          );
          if (res.changes === 1) {
            report.cancelledForKillSwitch += 1;
            await recordAuditEvent(this.db, {
              actorId: this.workerId,
              actorType: 'system',
              action: 'task.recovery_cancelled_kill_switch',
              resourceType: 'task',
              resourceId: task.id,
              outcome: 'success',
              metadata: { previousOwner: task.lease_owner, fenceVersion: nextFence },
            });
          }
          continue;
        }

        // CRITICAL: Never auto-retry tasks with uncertain or in-flight external side effects!
        if (task.external_effect_state === 'in_flight' || task.external_effect_state === 'unknown') {
          const res = await this.db.execute(
            `UPDATE tasks
             SET status = 'blocked',
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_expires_at = NULL,
                 fence_version = ?,
                 failure_class = 'unknown_external_effect',
                 verification_status = 'unverified',
                 error_message = 'Lease expired while external side effect status was unknown. Automatic retry refused; human reconciliation required.',
                 updated_at = ?
             WHERE id = ? AND status = 'running' AND fence_version = ?`,
            [nextFence, ts, task.id, currentFence],
          );
          if (res.changes === 1) {
            report.blockedUnknownEffect += 1;
            await createNotification(this.db, {
              severity: 'critical',
              title: 'External Effect Reconciliation Required',
              message: `Task '${task.objective.slice(0, 100)}' lost its lease while an external operation was ${task.external_effect_state}. Auto-retry blocked to prevent duplicate consequential actions.`,
            });
            await recordAuditEvent(this.db, {
              actorId: this.workerId,
              actorType: 'system',
              action: 'task.recovery_blocked_unknown_effect',
              resourceType: 'task',
              resourceId: task.id,
              outcome: 'pending',
              metadata: { externalEffectState: task.external_effect_state, fenceVersion: nextFence },
            });
          }
          continue;
        }

        // Exhausted retries → terminal dead-lettered failure
        if (retryCount >= maxRetries) {
          const res = await this.db.execute(
            `UPDATE tasks
             SET status = 'failed',
                 lease_owner = NULL,
                 lease_token = NULL,
                 lease_expires_at = NULL,
                 fence_version = ?,
                 failure_class = 'permanent',
                 dead_lettered_at = ?,
                 classification = 'failed_action',
                 verification_status = 'failed',
                 error_message = 'Lease expired and maximum retry attempts exhausted (dead-lettered).',
                 updated_at = ?
             WHERE id = ? AND status = 'running' AND fence_version = ?`,
            [nextFence, ts, ts, task.id, currentFence],
          );
          if (res.changes === 1) {
            report.deadLettered += 1;
            await createNotification(this.db, {
              severity: 'warning',
              title: 'Task Dead-Lettered After Lease Expiry',
              message: `Task '${task.objective.slice(0, 100)}' exhausted ${maxRetries} retries and moved to terminal failed state.`,
            });
            await recordAuditEvent(this.db, {
              actorId: this.workerId,
              actorType: 'system',
              action: 'task.recovery_dead_lettered',
              resourceType: 'task',
              resourceId: task.id,
              outcome: 'failure',
              metadata: { retryCount, maxRetries, previousOwner: task.lease_owner, fenceVersion: nextFence },
            });
          }
          continue;
        }

        // Safe transient recovery → increment attempt count, bump fence, schedule retry
        const nextAttempts = retryCount + 1;
        const backoffMs = Math.min(60_000, 1000 * 2 ** nextAttempts);
        const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
        const res = await this.db.execute(
          `UPDATE tasks
           SET status = 'queued',
               retry_count = ?,
               next_retry_at = ?,
               lease_owner = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               fence_version = ?,
               failure_class = 'transient',
               error_message = ?,
               updated_at = ?
           WHERE id = ? AND status = 'running' AND fence_version = ?`,
          [nextAttempts, nextRetryAt, nextFence, `Recovered expired lease from ${task.lease_owner ?? 'unknown worker'}; attempt ${nextAttempts}/${maxRetries}.`, ts, task.id, currentFence],
        );
        if (res.changes === 1) {
          report.requeued += 1;
          await recordAuditEvent(this.db, {
            actorId: this.workerId,
            actorType: 'system',
            action: 'task.lease_recovered',
            resourceType: 'task',
            resourceId: task.id,
            outcome: 'success',
            metadata: { previousOwner: task.lease_owner, nextAttempts, maxRetries, nextRetryAt, fenceVersion: nextFence },
          });
        }
      }

      return report;
    });

    return outcome.acquired && outcome.result ? outcome.result : empty;
  }

  /**
   * Atomically claim up to `limit` queued tasks using PostgreSQL FOR UPDATE SKIP LOCKED
   * or serialized BEGIN IMMEDIATE transactions on SQLite.
   */
  public async claimNextQueuedTasks(limit = 3): Promise<TaskLease[]> {
    const killSwitch = await this.policyEngine.getKillSwitchState();
    if (killSwitch.active) return [];

    const now = nowIso();
    const expiresAt = new Date(Date.now() + this.leaseDurationMs).toISOString();
    const safeLimit = Math.max(1, Math.min(20, limit));

    if (this.db.dialect === 'postgres') {
      return this.db.transaction(async (tx) => {
        const candidates = await tx.query<{ id: string }>(
          `SELECT id FROM tasks
           WHERE status = 'queued'
             AND (next_retry_at IS NULL OR next_retry_at <= ?)
           ORDER BY
             CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
             created_at ASC
           LIMIT ?
           FOR UPDATE SKIP LOCKED`,
          [now, safeLimit],
        );
        const leases: TaskLease[] = [];
        for (const c of candidates) {
          const leaseToken = uid();
          const row = await tx.queryOne<{ id: string; fence_version: unknown }>(
            `UPDATE tasks
             SET status = 'running',
                 lease_owner = ?,
                 lease_token = ?,
                 lease_expires_at = ?,
                 last_heartbeat_at = ?,
                 fence_version = fence_version + 1,
                 updated_at = ?
             WHERE id = ? AND status = 'queued'
             RETURNING id, fence_version`,
            [this.workerId, leaseToken, expiresAt, now, now, c.id],
          );
          if (row) {
            leases.push({
              taskId: row.id,
              workerId: this.workerId,
              leaseToken,
              fenceVersion: tx.toNum(row.fence_version),
              leaseExpiresAt: expiresAt,
            });
          }
        }
        return leases;
      });
    }

    // SQLite serialized atomic claim
    return this.db.transaction(async (tx) => {
      const candidates = await tx.query<{ id: string }>(
        `SELECT id FROM tasks
         WHERE status = 'queued'
           AND (next_retry_at IS NULL OR next_retry_at <= ?)
         ORDER BY
           CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
           created_at ASC
         LIMIT ?`,
        [now, safeLimit],
      );
      const leases: TaskLease[] = [];
      for (const c of candidates) {
        const leaseToken = uid();
        const res = await tx.execute(
          `UPDATE tasks
           SET status = 'running',
               lease_owner = ?,
               lease_token = ?,
               lease_expires_at = ?,
               last_heartbeat_at = ?,
               fence_version = fence_version + 1,
               updated_at = ?
           WHERE id = ? AND status = 'queued'`,
          [this.workerId, leaseToken, expiresAt, now, now, c.id],
        );
        if (res.changes === 1) {
          const updated = await tx.queryOne<{ fence_version: unknown }>('SELECT fence_version FROM tasks WHERE id = ?', [c.id]);
          leases.push({
            taskId: c.id,
            workerId: this.workerId,
            leaseToken,
            fenceVersion: tx.toNum(updated?.fence_version),
            leaseExpiresAt: expiresAt,
          });
        }
      }
      return leases;
    });
  }

  /**
   * Atomically claim a specific queued task (returns null if already claimed/not queued).
   */
  public async claimTaskById(taskId: string): Promise<TaskLease | null> {
    if ((await this.policyEngine.getKillSwitchState()).active) return null;
    const now = nowIso();
    const expiresAt = new Date(Date.now() + this.leaseDurationMs).toISOString();
    const leaseToken = uid();

    return this.db.transaction(async (tx) => {
      const res = await tx.execute(
        `UPDATE tasks
         SET status = 'running',
             lease_owner = ?,
             lease_token = ?,
             lease_expires_at = ?,
             last_heartbeat_at = ?,
             fence_version = fence_version + 1,
             updated_at = ?
         WHERE id = ? AND status = 'queued'`,
        [this.workerId, leaseToken, expiresAt, now, now, taskId],
      );
      if (res.changes !== 1) return null;
      const updated = await tx.queryOne<{ fence_version: unknown }>('SELECT fence_version FROM tasks WHERE id = ?', [taskId]);
      return {
        taskId,
        workerId: this.workerId,
        leaseToken,
        fenceVersion: tx.toNum(updated?.fence_version),
        leaseExpiresAt: expiresAt,
      };
    });
  }

  public async renewLease(lease: TaskLease): Promise<boolean> {
    const now = nowIso();
    const nextExpiry = new Date(Date.now() + this.leaseDurationMs).toISOString();
    const res = await this.db.execute(
      `UPDATE tasks
       SET lease_expires_at = ?, last_heartbeat_at = ?, updated_at = ?
       WHERE id = ? AND status = 'running' AND lease_token = ? AND fence_version = ?`,
      [nextExpiry, now, now, lease.taskId, lease.leaseToken, lease.fenceVersion],
    );
    if (res.changes === 1) {
      lease.leaseExpiresAt = nextExpiry;
      return true;
    }
    return false;
  }

  public async commitCompletionIfFenced(
    lease: TaskLease,
    payload: { evidenceSummary: string; finalOutcome: string },
  ): Promise<{ committed: boolean }> {
    const ts = nowIso();
    const res = await this.db.execute(
      `UPDATE tasks
       SET status = 'completed',
           classification = 'completed_action',
           verification_status = 'verified',
           evidence_summary = ?,
           final_outcome = ?,
           error_message = NULL,
           failure_class = NULL,
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           updated_at = ?
       WHERE id = ? AND status = 'running' AND lease_token = ? AND fence_version = ?`,
      [payload.evidenceSummary, payload.finalOutcome, ts, lease.taskId, lease.leaseToken, lease.fenceVersion],
    );
    if (res.changes !== 1) {
      await recordAuditEvent(this.db, {
        actorId: lease.workerId,
        actorType: 'system',
        action: 'task.stale_worker_rejected',
        resourceType: 'task',
        resourceId: lease.taskId,
        outcome: 'denied',
        metadata: { fenceVersion: lease.fenceVersion, reason: 'lease_token_or_fence_mismatch' },
      });
      return { committed: false };
    }
    return { committed: true };
  }

  public async submitCommand(params: {
    command: string;
    mode: AutonomyMode;
    priority: TaskPriority;
    workspaceId: string;
    idempotencyKey?: string;
    user: PublicUser;
    preferredProvider?: 'gemini' | 'openai' | 'anthropic' | 'local_rule_planner';
    preferredModel?: string;
    temperature?: number;
    maxTokens?: number;
    dailyAiCostCapUsd?: number;
  }): Promise<{
    task: TaskRecord;
    duplicate: boolean;
    warnings: string[];
    plannerNote: string;
    approvalId: string | null;
  }> {
    const idempotencyKey =
      params.idempotencyKey?.trim() ||
      `cmd:${params.user.id}:${simpleHash(params.command.trim().toLowerCase() + ':' + nowIso().slice(0, 16))}`;

    const existing = await this.db.queryOne<TaskRow>('SELECT * FROM tasks WHERE idempotency_key = ?', [idempotencyKey]);
    if (existing) {
      return {
        task: (await this.getTaskWithSteps(existing.id))!,
        duplicate: true,
        warnings: ['Duplicate command suppressed by idempotency protection. Returning existing task record.'],
        plannerNote: 'Idempotency guard matched an existing task.',
        approvalId: null,
      };
    }

    const guard = inspectUntrustedText(params.command);
    if (guard.flagged) {
      const blockedId = uid();
      const ts = nowIso();
      await this.db.execute(
        `INSERT INTO tasks (
           id, workspace_id, objective, description, priority, mode, assigned_agent_id,
           status, required_permissions_json, dependencies_json, action_type, risk_tier,
           idempotency_key, planner_provider, classification, verification_status,
           failure_class, error_message, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'escalate', 'governance', 'blocked', '[]', '[]', 'policy.override', 'critical', ?, 'prompt_guard', 'failed_action', 'failed', 'policy', ?, ?, ?, ?)`,
        [
          blockedId,
          params.workspaceId,
          params.command.slice(0, 180),
          guard.sanitizedText,
          params.priority,
          idempotencyKey,
          `Blocked by prompt-injection guard: ${guard.reasons.join('; ')}`,
          params.user.id,
          ts,
          ts,
        ],
      );
      await recordAuditEvent(this.db, {
        actorId: params.user.id,
        actorType: 'policy',
        action: 'command.blocked_prompt_injection',
        resourceType: 'task',
        resourceId: blockedId,
        outcome: 'denied',
        metadata: { reasons: guard.reasons },
      });
      await createNotification(this.db, {
        severity: 'critical',
        title: 'Prompt Injection Attempt Blocked',
        message: guard.reasons.join('; '),
      });
      return {
        task: (await this.getTaskWithSteps(blockedId))!,
        duplicate: false,
        warnings: guard.reasons,
        plannerNote: 'Blocked before model planning by independent prompt-injection guard.',
        approvalId: null,
      };
    }

    const killSwitch = await this.policyEngine.getKillSwitchState();
    if (killSwitch.active) {
      const blockedId = uid();
      const ts = nowIso();
      await this.db.execute(
        `INSERT INTO tasks (
           id, workspace_id, objective, description, priority, mode, assigned_agent_id,
           status, required_permissions_json, dependencies_json, action_type, risk_tier,
           idempotency_key, planner_provider, classification, verification_status,
           failure_class, error_message, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 'escalate', 'governance', 'blocked', '[]', '[]', 'kill_switch.blocked', 'critical', ?, 'policy_engine', 'failed_action', 'failed', 'kill_switch', ?, ?, ?, ?)`,
        [
          blockedId,
          params.workspaceId,
          params.command.slice(0, 180),
          guard.sanitizedText,
          params.priority,
          idempotencyKey,
          `Blocked: global emergency kill switch is active (${killSwitch.reason ?? 'unspecified'}).`,
          params.user.id,
          ts,
          ts,
        ],
      );
      return {
        task: (await this.getTaskWithSteps(blockedId))!,
        duplicate: false,
        warnings: [`Kill switch active: ${killSwitch.reason ?? 'execution halted'}`],
        plannerNote: 'Stopped by global emergency kill switch.',
        approvalId: null,
      };
    }

    const planned = await this.aiRouter.planCommand({
      command: guard.sanitizedText,
      preferredProvider: params.preferredProvider,
      preferredModel: params.preferredModel,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      workspaceId: params.workspaceId,
      mode: params.mode,
      dailyAiCostCapUsd: params.dailyAiCostCapUsd,
    });

    const plan = planned.plan;

    // Evaluate top-level plan AND EVERY planned step; strictest decision wins
    const topDecision = await this.policyEngine.evaluate({
      agentId: plan.primaryAgentId,
      actionType: plan.primaryActionType,
      requiredPermissions: plan.requiredPermissions,
      estimatedCostNgn: plan.estimatedCostNgn,
      actorId: params.user.id,
    });

    let effectiveAllowed = topDecision.allowed;
    let effectiveRequiresApproval = topDecision.requiresApproval;
    let effectiveRequiresAdult = topDecision.requiresAdultAuthorizer;
    let effectiveRiskTier: TaskRecord['riskTier'] = topDecision.riskTier;
    let effectiveReason = topDecision.reason;
    let effectiveRuleId = topDecision.ruleId;

    for (const step of plan.steps) {
      const sd = await this.policyEngine.evaluate({
        agentId: step.agentId,
        actionType: step.actionType,
        requiredPermissions: step.requiredPermissions,
        estimatedCostNgn: step.estimatedCostNgn,
        actorId: params.user.id,
      });
      if (RISK_ORDER[sd.riskTier] > RISK_ORDER[effectiveRiskTier]) effectiveRiskTier = sd.riskTier;
      if (!sd.allowed) {
        effectiveAllowed = false;
        effectiveReason = sd.reason;
        effectiveRuleId = sd.ruleId;
        if (sd.requiresAdultAuthorizer) effectiveRequiresAdult = true;
      } else if (sd.requiresApproval) {
        effectiveRequiresApproval = true;
        if (sd.requiresAdultAuthorizer) effectiveRequiresAdult = true;
        if (!topDecision.requiresApproval) {
          effectiveReason = sd.reason;
          effectiveRuleId = sd.ruleId;
        }
      }
    }

    const policy = {
      allowed: effectiveAllowed,
      requiresApproval: effectiveRequiresApproval,
      requiresAdultAuthorizer: effectiveRequiresAdult,
      riskTier: effectiveRiskTier,
      reason: effectiveReason,
      ruleId: effectiveRuleId,
    };

    let initialStatus: TaskStatus = 'queued';
    let errorMessage: string | null = null;
    let approvalId: string | null = null;

    if (!policy.allowed) {
      initialStatus = 'blocked';
      errorMessage = policy.reason;
    } else if (policy.requiresApproval || params.mode === 'escalate') {
      initialStatus = 'awaiting_approval';
      approvalId = uid();
    } else if (params.mode === 'plan' || params.mode === 'observe') {
      initialStatus = 'completed';
    }

    const taskId = uid();
    const ts = nowIso();

    try {
      await this.db.transaction(async (tx) => {
        await tx.execute(
          `INSERT INTO tasks (
             id, workspace_id, objective, description, priority, mode, assigned_agent_id,
             status, required_permissions_json, dependencies_json, action_type, risk_tier,
             idempotency_key, estimated_cost_ngn, planner_provider, classification,
             verification_status, evidence_summary, final_outcome, error_message,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            taskId,
            params.workspaceId,
            plan.objective,
            plan.summary,
            params.priority,
            params.mode,
            plan.primaryAgentId,
            initialStatus,
            JSON.stringify(plan.requiredPermissions),
            plan.primaryActionType,
            policy.riskTier,
            idempotencyKey,
            plan.estimatedCostNgn,
            `${planned.provider}:${planned.model}`,
            initialStatus === 'awaiting_approval' ? 'pending_approval' : plan.classification,
            initialStatus === 'completed' ? 'verified' : initialStatus === 'blocked' ? 'failed' : 'pending',
            initialStatus === 'completed' ? `Plan generated cleanly in ${params.mode} mode (no write actions executed).` : null,
            initialStatus === 'completed' ? plan.summary : null,
            errorMessage,
            params.user.id,
            ts,
            ts,
          ],
        );

        for (let idx = 0; idx < plan.steps.length; idx++) {
          const step = plan.steps[idx]!;
          await tx.execute(
            `INSERT INTO task_steps (
               id, task_id, step_order, title, agent_id, action_type, status, risk_tier, input_json
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              uid(),
              taskId,
              idx + 1,
              step.title,
              step.agentId,
              step.actionType,
              initialStatus === 'blocked'
                ? 'blocked'
                : initialStatus === 'awaiting_approval'
                  ? 'awaiting_approval'
                  : initialStatus === 'completed'
                    ? 'completed'
                    : 'queued',
              policy.riskTier,
              JSON.stringify({
                description: step.description,
                requiredPermissions: step.requiredPermissions,
                estimatedCostNgn: step.estimatedCostNgn,
              }),
            ],
          );
        }

        if (approvalId) {
          await tx.execute(
            `INSERT INTO approvals (
               id, task_id, workspace_id, requested_by_agent_id, action_type, title, summary,
               risk_tier, requires_adult_authorizer, estimated_cost_ngn, payload_json, status, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
            [
              approvalId,
              taskId,
              params.workspaceId,
              plan.primaryAgentId,
              plan.primaryActionType,
              `Approval required: ${plan.objective.slice(0, 120)}`,
              policy.reason,
              policy.riskTier,
              tx.toBool(policy.requiresAdultAuthorizer),
              plan.estimatedCostNgn,
              JSON.stringify({
                taskId,
                actionType: plan.primaryActionType,
                requiredPermissions: plan.requiredPermissions,
              }),
              ts,
            ],
          );
        }
      });
    } catch (err) {
      // Handle concurrent duplicate idempotency_key insert cleanly!
      const raceExisting = await this.db.queryOne<TaskRow>('SELECT * FROM tasks WHERE idempotency_key = ?', [idempotencyKey]);
      if (raceExisting) {
        return {
          task: (await this.getTaskWithSteps(raceExisting.id))!,
          duplicate: true,
          warnings: ['Duplicate concurrent command suppressed by database unique idempotency constraint.'],
          plannerNote: 'Idempotency guard matched an existing task.',
          approvalId: null,
        };
      }
      throw err;
    }

    await recordExecutionLog(this.db, {
      taskId,
      agentId: plan.primaryAgentId,
      level: initialStatus === 'blocked' ? 'warn' : 'info',
      event: `task.${initialStatus}`,
      details: { ruleId: policy.ruleId, reason: policy.reason, planner: planned.provider },
    });

    if (approvalId) {
      await createNotification(this.db, {
        severity: policy.requiresAdultAuthorizer ? 'critical' : 'warning',
        title: policy.requiresAdultAuthorizer ? 'Adult Authorization Required' : 'Approval Required',
        message: `${plan.objective.slice(0, 120)} — ${policy.reason}`,
      });
    } else if (initialStatus === 'blocked') {
      await createNotification(this.db, {
        severity: 'warning',
        title: 'Task Blocked by Policy',
        message: `${plan.objective.slice(0, 100)} — ${policy.reason}`,
      });
    }

    if (initialStatus === 'queued') {
      await this.executeTaskNow(taskId);
    }

    return {
      task: (await this.getTaskWithSteps(taskId))!,
      duplicate: false,
      warnings: [...plan.warnings, ...(errorMessage ? [errorMessage] : [])],
      plannerNote: planned.note,
      approvalId,
    };
  }

  public async processNextTick(): Promise<number> {
    if (this.isTicking) return 0;
    this.isTicking = true;
    this.lastTickAt = nowIso();
    let processed = 0;

    try {
      if ((await this.policyEngine.getKillSwitchState()).active) return 0;
      await this.recoverExpiredLeases();

      const leases = await this.claimNextQueuedTasks(3);
      for (const lease of leases) {
        await this.executeClaimedTask(lease);
        processed += 1;
      }
    } finally {
      this.isTicking = false;
    }
    return processed;
  }

  public async executeTaskNow(taskId: string): Promise<TaskRecord> {
    const task = await this.db.queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ?', [taskId]);
    if (!task) throw new Error('Task not found.');

    if ((await this.policyEngine.getKillSwitchState()).active) {
      throw new KillSwitchError('Cannot execute task while global emergency kill switch is active.');
    }
    if (task.status === 'cancelled' || task.status === 'completed' || task.status === 'blocked') {
      return (await this.getTaskWithSteps(taskId))!;
    }

    const lease = await this.claimTaskById(taskId);
    if (!lease) {
      // Already claimed by another worker or no longer queued
      return (await this.getTaskWithSteps(taskId))!;
    }
    return this.executeClaimedTask(lease);
  }

  public async executeClaimedTask(lease: TaskLease): Promise<TaskRecord> {
    const task = await this.db.queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ?', [lease.taskId]);
    if (!task) throw new Error('Task not found.');

    let leaseLost = false;
    const heartbeat = setInterval(() => {
      this.renewLease(lease)
        .then((ok) => {
          if (!ok) leaseLost = true;
        })
        .catch(() => {
          leaseLost = true;
        });
    }, this.heartbeatIntervalMs);
    heartbeat.unref?.();

    const ts = nowIso();
    await this.db.execute(`UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?`, [ts, task.assigned_agent_id]);

    const steps = await this.db.query<StepRow>(
      'SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_order ASC',
      [lease.taskId],
    );
    const evidenceParts: string[] = [];

    try {
      for (const step of steps) {
        if (leaseLost) {
          throw new LeaseLostError('Worker lost task lease during execution; aborting to avoid stale writes.');
        }
        if ((await this.policyEngine.getKillSwitchState()).active) {
          throw new KillSwitchError('Halted mid-execution by global emergency kill switch.');
        }

        const stepInput = parseJsonField<{
          description?: string;
          requiredPermissions?: string[];
          estimatedCostNgn?: number;
        }>(step.input_json, {});

        const agentMeta = await this.db.queryOne<{ denied_actions_json: unknown }>(
          'SELECT denied_actions_json FROM agents WHERE id = ?',
          [step.agent_id],
        );
        const deniedList = parseJsonField<string[]>(agentMeta?.denied_actions_json, []);
        if (deniedList.includes(step.action_type)) {
          const reason = `Action '${step.action_type}' is explicitly listed in denied_actions for agent '${step.agent_id}'.`;
          await this.db.execute(
            "UPDATE task_steps SET status = 'blocked', evidence_summary = ?, completed_at = ? WHERE id = ?",
            [reason, nowIso(), step.id],
          );
          throw new PolicyBlockError(reason);
        }

        const stepDecision = await this.policyEngine.evaluate({
          agentId: step.agent_id,
          actionType: step.action_type,
          requiredPermissions: stepInput.requiredPermissions ?? [],
          estimatedCostNgn: stepInput.estimatedCostNgn ?? 0,
          actorId: `agent:${step.agent_id}`,
        });

        if (!stepDecision.allowed || stepDecision.requiresApproval) {
          await this.db.execute(
            "UPDATE task_steps SET status = 'blocked', evidence_summary = ?, completed_at = ? WHERE id = ?",
            [stepDecision.reason, nowIso(), step.id],
          );
          throw new PolicyBlockError(`Step blocked by policy: ${stepDecision.reason}`);
        }

        await this.db.execute("UPDATE task_steps SET status = 'running', started_at = ? WHERE id = ?", [
          nowIso(),
          step.id,
        ]);

        const result = await this.agentRunner.executeStep({
          taskId: lease.taskId,
          agentId: step.agent_id,
          actionType: step.action_type,
          title: step.title,
          description: stepInput.description ?? '',
        });

        if (leaseLost || !(await this.renewLease(lease))) {
          throw new LeaseLostError('Lease lost before committing step result; stale worker fenced out.');
        }

        await this.db.execute(
          `UPDATE task_steps
           SET status = 'completed', output_json = ?, evidence_summary = ?, completed_at = ?
           WHERE id = ?`,
          [JSON.stringify(result.output), result.evidenceSummary, nowIso(), step.id],
        );

        evidenceParts.push(`[${step.agent_id}] ${result.evidenceSummary}`);
      }

      const finalEvidence = evidenceParts.join(' | ');
      const { committed } = await this.commitCompletionIfFenced(lease, {
        evidenceSummary: finalEvidence,
        finalOutcome: `Executed ${steps.length} verified step(s) within policy bounds. No unapproved external writes performed.`,
      });

      if (committed) {
        await this.db.execute(`UPDATE agents SET status = 'idle', updated_at = ? WHERE id = ?`, [
          nowIso(),
          task.assigned_agent_id,
        ]);
        await recordExecutionLog(this.db, {
          taskId: lease.taskId,
          agentId: task.assigned_agent_id,
          level: 'info',
          event: 'task.completed',
          details: { steps: steps.length, verified: true, fenceVersion: lease.fenceVersion },
        });
      }
    } catch (err) {
      if (err instanceof LeaseLostError) {
        await recordAuditEvent(this.db, {
          actorId: lease.workerId,
          actorType: 'system',
          action: 'task.stale_worker_aborted',
          resourceType: 'task',
          resourceId: lease.taskId,
          outcome: 'denied',
          metadata: { fenceVersion: lease.fenceVersion, error: err.message },
        });
      } else {
        const msg = (err as Error).message || 'Execution error';
        const isPolicyOrKill = err instanceof PolicyBlockError || err instanceof KillSwitchError;
        const hasUncertainEffect =
          task.external_effect_state === 'in_flight' || task.external_effect_state === 'unknown';
        const retries = this.db.toNum(task.retry_count) + 1;
        const maxRetries = this.db.toNum(task.max_retries);
        const canRetry = !isPolicyOrKill && !hasUncertainEffect && retries <= maxRetries;
        const backoffMs = Math.min(60_000, 1000 * 2 ** retries);
        const nextRetryAt = canRetry ? new Date(Date.now() + backoffMs).toISOString() : null;
        const failStatus: TaskStatus = isPolicyOrKill || hasUncertainEffect ? 'blocked' : canRetry ? 'queued' : 'failed';
        const failureClass = err instanceof KillSwitchError
          ? 'kill_switch'
          : err instanceof PolicyBlockError
            ? 'policy'
            : hasUncertainEffect
              ? 'unknown_external_effect'
              : canRetry
                ? 'transient'
                : 'permanent';
        const failTs = nowIso();

        // Fenced failure write — cannot overwrite a newer worker's state!
        const res = await this.db.execute(
          `UPDATE tasks
           SET status = ?,
               retry_count = ?,
               next_retry_at = ?,
               failure_class = ?,
               dead_lettered_at = ?,
               classification = 'failed_action',
               verification_status = 'failed',
               error_message = ?,
               lease_owner = NULL,
               lease_token = NULL,
               lease_expires_at = NULL,
               updated_at = ?
           WHERE id = ? AND status = 'running' AND lease_token = ? AND fence_version = ?`,
          [
            failStatus,
            retries,
            nextRetryAt,
            failureClass,
            failStatus === 'failed' ? failTs : null,
            msg,
            failTs,
            lease.taskId,
            lease.leaseToken,
            lease.fenceVersion,
          ],
        );

        if (res.changes === 1) {
          // Do NOT flip agent back to 'idle' if global kill switch fired mid-step!
          const nextAgentStatus = err instanceof KillSwitchError ? 'paused' : 'idle';
          await this.db.execute(`UPDATE agents SET status = ?, updated_at = ? WHERE id = ?`, [
            nextAgentStatus,
            failTs,
            task.assigned_agent_id,
          ]);
          await recordExecutionLog(this.db, {
            taskId: lease.taskId,
            agentId: task.assigned_agent_id,
            level: 'error',
            event: `task.${failStatus}`,
            details: { error: msg, failureClass, retryCount: retries, nextRetryAt, fenceVersion: lease.fenceVersion },
          });
          if (failStatus === 'failed') {
            await createNotification(this.db, {
              severity: 'warning',
              title: 'Task Failed After Retries',
              message: `${task.objective.slice(0, 100)} — ${msg}`,
            });
          }
        }
      }
    } finally {
      clearInterval(heartbeat);
    }

    return (await this.getTaskWithSteps(lease.taskId))!;
  }

  public async decideApproval(params: {
    approvalId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    user: PublicUser;
  }): Promise<ApprovalRecord> {
    if (params.decision === 'approved' && (await this.policyEngine.getKillSwitchState()).active) {
      throw new KillSwitchError('Cannot approve actions while global emergency kill switch is active.');
    }

    const ts = nowIso();
    let requiresAdult = false;

    await this.db.transaction(async (tx) => {
      // Re-verify kill switch inside transaction for multi-instance consistency
      if (params.decision === 'approved' && (await this.policyEngine.getKillSwitchState(tx)).active) {
        throw new KillSwitchError('Cannot approve actions while global emergency kill switch is active.');
      }

      const row = await tx.queryOne<ApprovalRow>(
        this.db.dialect === 'postgres'
          ? 'SELECT * FROM approvals WHERE id = ? FOR UPDATE'
          : 'SELECT * FROM approvals WHERE id = ?',
        [params.approvalId],
      );
      if (!row) throw new Error('Approval record not found.');
      if (row.status !== 'pending') throw new Error(`Approval has already been ${row.status}.`);
      requiresAdult = tx.fromBool(row.requires_adult_authorizer);

      if (params.decision === 'approved' && requiresAdult && !params.user.isAdultAuthorizer) {
        await recordAuditEvent(tx, {
          actorId: params.user.id,
          actorType: 'user',
          action: 'approval.decide',
          resourceType: 'approval',
          resourceId: params.approvalId,
          outcome: 'denied',
          metadata: { reason: 'adult_authorizer_required' },
        });
        throw new Error(
          'This consequential action requires approval from an authorized adult account holder (isAdultAuthorizer = true).',
        );
      }

      const payload = parseJsonField<{ expenseId?: string }>(row.payload_json, {});

      if (params.decision === 'approved' && payload.expenseId) {
        const exp = await tx.queryOne<{ line_item_id: string | null; amount_ngn: unknown; category: string }>(
          'SELECT line_item_id, amount_ngn, category FROM expenses WHERE id = ?',
          [payload.expenseId],
        );
        if (exp) {
          // Lock the budget line row in PostgreSQL before checking headroom!
          if (tx.dialect === 'postgres') {
            await tx.queryOne(
              `SELECT id FROM budget_line_items
               WHERE category = ? AND budget_id = 'budget-caravan-launch'
               FOR UPDATE`,
              [exp.category],
            );
          }
          const check = await this.policyEngine.checkBudgetHeadroom(exp.category, tx.toNum(exp.amount_ngn), tx);
          if (!check.withinBudget) {
            throw new PolicyBlockError(`Budget headroom exceeded at approval time: ${check.reason}`);
          }
        }
      }

      const updated = await tx.execute(
        `UPDATE approvals
         SET status = ?, decision_reason = ?, decided_by = ?, decided_at = ?
         WHERE id = ? AND status = 'pending'`,
        [params.decision, params.reason.trim() || null, params.user.id, ts, params.approvalId],
      );
      if (updated.changes !== 1) {
        throw new Error('Approval decision conflicted with a concurrent update.');
      }

      if (payload.expenseId) {
        const exp = await tx.queryOne<{ line_item_id: string | null; amount_ngn: unknown; category: string }>(
          'SELECT line_item_id, amount_ngn, category FROM expenses WHERE id = ?',
          [payload.expenseId],
        );
        if (exp) {
          await tx.execute('UPDATE expenses SET status = ? WHERE id = ?', [
            params.decision === 'approved' ? 'approved' : 'rejected',
            payload.expenseId,
          ]);
          if (params.decision === 'approved') {
            if (exp.line_item_id) {
              await tx.execute(
                `UPDATE budget_line_items
                 SET committed_ngn = committed_ngn + ?
                 WHERE id = ? AND budget_id = 'budget-caravan-launch'`,
                [tx.toNum(exp.amount_ngn), exp.line_item_id],
              );
            } else {
              await tx.execute(
                `UPDATE budget_line_items
                 SET committed_ngn = committed_ngn + ?
                 WHERE category = ? AND budget_id = 'budget-caravan-launch'`,
                [tx.toNum(exp.amount_ngn), exp.category],
              );
            }
          }
        }
      }

      if (row.task_id) {
        if (params.decision === 'approved') {
          await tx.execute(
            `UPDATE tasks
             SET status = 'completed',
                 classification = 'completed_action',
                 verification_status = 'verified',
                 evidence_summary = ?,
                 final_outcome = ?,
                 updated_at = ?
             WHERE id = ?`,
            [
              `Approved by ${params.user.displayName} (${params.user.role}). Note: no external payment/deploy/message was fabricated — ready for connected integration execution.`,
              `Approved with reason: ${params.reason.trim() || 'Authorized'}`,
              ts,
              row.task_id,
            ],
          );
        } else {
          await tx.execute(
            `UPDATE tasks
             SET status = 'cancelled',
                 classification = 'failed_action',
                 error_message = ?,
                 updated_at = ?
             WHERE id = ?`,
            [`Rejected by ${params.user.displayName}: ${params.reason.trim() || 'No reason provided'}`, ts, row.task_id],
          );
        }
      }

      await recordAuditEvent(tx, {
        actorId: params.user.id,
        actorType: 'user',
        action: `approval.${params.decision}`,
        resourceType: 'approval',
        resourceId: params.approvalId,
        outcome: 'success',
        metadata: { requiresAdultAuthorizer: requiresAdult, reason: params.reason },
      });
    });

    const refreshed = await this.db.queryOne<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', [params.approvalId]);
    return this.mapApproval(refreshed!);
  }

  public async cancelTask(taskId: string, actorId: string): Promise<TaskRecord> {
    const task = await this.db.queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ?', [taskId]);
    if (!task) throw new Error('Task not found.');
    if (task.status === 'completed' || task.status === 'cancelled') {
      return (await this.getTaskWithSteps(taskId))!;
    }
    const ts = nowIso();
    await this.db.execute(
      `UPDATE tasks
       SET status = 'cancelled',
           lease_owner = NULL,
           lease_token = NULL,
           lease_expires_at = NULL,
           fence_version = fence_version + 1,
           error_message = 'Cancelled by user.',
           updated_at = ?
       WHERE id = ?`,
      [ts, taskId],
    );
    await recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'task.cancel',
      resourceType: 'task',
      resourceId: taskId,
      outcome: 'success',
    });
    return (await this.getTaskWithSteps(taskId))!;
  }

  public async getTaskWithSteps(taskId: string): Promise<TaskRecord | null> {
    const row = await this.db.queryOne<TaskRow>('SELECT * FROM tasks WHERE id = ?', [taskId]);
    if (!row) return null;
    const steps = await this.db.query<StepRow>(
      'SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_order ASC',
      [taskId],
    );
    return this.mapTask(row, steps.map((s) => this.mapStep(s)));
  }

  public async listTasks(limit = 50): Promise<TaskRecord[]> {
    const rows = await this.db.query<TaskRow>('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?', [
      Math.min(200, limit),
    ]);
    return rows.map((r) => this.mapTask(r));
  }

  public async listApprovals(status?: string): Promise<ApprovalRecord[]> {
    const rows = status
      ? await this.db.query<ApprovalRow>('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT 100', [
          status,
        ])
      : await this.db.query<ApprovalRow>('SELECT * FROM approvals ORDER BY created_at DESC LIMIT 100');
    return rows.map((r) => this.mapApproval(r));
  }

  public async recordOutboundMessageIdempotent(key: string, channel: string, recipient: string): Promise<boolean> {
    const res = await this.db.execute(
      `INSERT INTO outbound_idempotency (key, channel, recipient, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO NOTHING`,
      [key, channel, recipient, nowIso()],
    );
    return res.changes === 1;
  }
}

function simpleHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}
