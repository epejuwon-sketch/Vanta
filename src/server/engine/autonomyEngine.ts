import type { VantaDatabase } from '../db/database.js';
import { nowIso, uid } from '../db/database.js';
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

interface TaskRow {
  id: string;
  workspace_id: string;
  objective: string;
  description: string;
  priority: TaskPriority;
  mode: AutonomyMode;
  assigned_agent_id: AgentId;
  status: TaskStatus;
  required_permissions_json: string;
  dependencies_json: string;
  action_type: string;
  risk_tier: TaskRecord['riskTier'];
  idempotency_key: string;
  retry_count: number;
  max_retries: number;
  next_retry_at: string | null;
  deadline_at: string | null;
  estimated_cost_ngn: number;
  planner_provider: string;
  classification: TaskRecord['classification'];
  verification_status: TaskRecord['verificationStatus'];
  evidence_summary: string | null;
  final_outcome: string | null;
  error_message: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface StepRow {
  id: string;
  task_id: string;
  step_order: number;
  title: string;
  agent_id: AgentId;
  action_type: string;
  status: TaskStatus;
  risk_tier: TaskStepRecord['riskTier'];
  input_json: string;
  output_json: string | null;
  evidence_summary: string | null;
  started_at: string | null;
  completed_at: string | null;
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
  requires_adult_authorizer: number;
  estimated_cost_ngn: number;
  payload_json: string;
  status: ApprovalRecord['status'];
  decision_reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
}

function mapTask(r: TaskRow, steps?: TaskStepRecord[]): TaskRecord {
  return {
    id: r.id,
    workspaceId: r.workspace_id,
    objective: r.objective,
    description: r.description,
    priority: r.priority,
    mode: r.mode,
    assignedAgentId: r.assigned_agent_id,
    status: r.status,
    requiredPermissions: JSON.parse(r.required_permissions_json || '[]') as string[],
    dependencies: JSON.parse(r.dependencies_json || '[]') as string[],
    actionType: r.action_type,
    riskTier: r.risk_tier,
    idempotencyKey: r.idempotency_key,
    retryCount: r.retry_count,
    maxRetries: r.max_retries,
    nextRetryAt: r.next_retry_at,
    deadlineAt: r.deadline_at,
    estimatedCostNgn: r.estimated_cost_ngn,
    plannerProvider: r.planner_provider,
    classification: r.classification,
    verificationStatus: r.verification_status,
    evidenceSummary: r.evidence_summary,
    finalOutcome: r.final_outcome,
    errorMessage: r.error_message,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    steps,
  };
}

function mapStep(r: StepRow): TaskStepRecord {
  return {
    id: r.id,
    taskId: r.task_id,
    stepOrder: r.step_order,
    title: r.title,
    agentId: r.agent_id,
    actionType: r.action_type,
    status: r.status,
    riskTier: r.risk_tier,
    inputJson: r.input_json,
    outputJson: r.output_json,
    evidenceSummary: r.evidence_summary,
    startedAt: r.started_at,
    completedAt: r.completed_at,
  };
}

function mapApproval(r: ApprovalRow): ApprovalRecord {
  return {
    id: r.id,
    taskId: r.task_id,
    workspaceId: r.workspace_id,
    requestedByAgentId: r.requested_by_agent_id,
    actionType: r.action_type,
    title: r.title,
    summary: r.summary,
    riskTier: r.risk_tier,
    requiresAdultAuthorizer: r.requires_adult_authorizer === 1,
    estimatedCostNgn: r.estimated_cost_ngn,
    payloadJson: r.payload_json,
    status: r.status,
    decisionReason: r.decision_reason,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at,
    createdAt: r.created_at,
  };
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

const RISK_ORDER: Record<TaskRecord['riskTier'], number> = { low: 1, medium: 2, high: 3, critical: 4 };

export class AutonomyEngine {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;
  public lastTickAt: string | null = null;

  constructor(
    private readonly db: VantaDatabase,
    private readonly policyEngine: PolicyEngine,
    private readonly aiRouter: AIRouter,
    private readonly agentRunner: AgentRunner,
  ) {}

  public startWorker(intervalMs = 2000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.processNextTick().catch((err) => {
        logEvent('error', 'autonomy.worker_error', { error: (err as Error).message });
      });
    }, intervalMs);
    this.timer.unref?.();
    logEvent('info', 'autonomy.worker_started', { intervalMs });
  }

  public stopWorker(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      logEvent('info', 'autonomy.worker_stopped');
    }
  }

  public isRunning(): boolean {
    return this.timer !== null;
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
      params.idempotencyKey?.trim() || `cmd:${params.user.id}:${simpleHash(params.command.trim().toLowerCase() + ':' + nowIso().slice(0, 16))}`;

    // Idempotency protection: prevent duplicate task execution
    const existing = this.db.raw.prepare('SELECT * FROM tasks WHERE idempotency_key = ?').get(idempotencyKey) as unknown as
      | TaskRow
      | undefined;
    if (existing) {
      return {
        task: this.getTaskWithSteps(existing.id)!,
        duplicate: true,
        warnings: ['Duplicate command suppressed by idempotency protection. Returning existing task record.'],
        plannerNote: 'Idempotency guard matched an existing task.',
        approvalId: null,
      };
    }

    // Prompt injection inspection
    const guard = inspectUntrustedText(params.command);
    if (guard.flagged) {
      const blockedId = uid();
      const ts = nowIso();
      this.db.raw.prepare(`
        INSERT INTO tasks (
          id, workspace_id, objective, description, priority, mode, assigned_agent_id,
          status, required_permissions_json, dependencies_json, action_type, risk_tier,
          idempotency_key, planner_provider, classification, verification_status,
          error_message, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'escalate', 'governance', 'blocked', '[]', '[]', 'policy.override', 'critical', ?, 'prompt_guard', 'failed_action', 'failed', ?, ?, ?, ?)
      `).run(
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
      );
      recordAuditEvent(this.db, {
        actorId: params.user.id,
        actorType: 'policy',
        action: 'command.blocked_prompt_injection',
        resourceType: 'task',
        resourceId: blockedId,
        outcome: 'denied',
        metadata: { reasons: guard.reasons },
      });
      createNotification(this.db, {
        severity: 'critical',
        title: 'Prompt Injection Attempt Blocked',
        message: guard.reasons.join('; '),
      });
      return {
        task: this.getTaskWithSteps(blockedId)!,
        duplicate: false,
        warnings: guard.reasons,
        plannerNote: 'Blocked before model planning by independent prompt-injection guard.',
        approvalId: null,
      };
    }

    // Check kill switch before accepting autonomous execution
    const killSwitch = this.policyEngine.getKillSwitchState();
    if (killSwitch.active) {
      const blockedId = uid();
      const ts = nowIso();
      this.db.raw.prepare(`
        INSERT INTO tasks (
          id, workspace_id, objective, description, priority, mode, assigned_agent_id,
          status, required_permissions_json, dependencies_json, action_type, risk_tier,
          idempotency_key, planner_provider, classification, verification_status,
          error_message, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'escalate', 'governance', 'blocked', '[]', '[]', 'kill_switch.blocked', 'critical', ?, 'policy_engine', 'failed_action', 'failed', ?, ?, ?, ?)
      `).run(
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
      );
      return {
        task: this.getTaskWithSteps(blockedId)!,
        duplicate: false,
        warnings: [`Kill switch active: ${killSwitch.reason ?? 'execution halted'}`],
        plannerNote: 'Stopped by global emergency kill switch.',
        approvalId: null,
      };
    }

    // Plan via AI router (respects fallback to honest deterministic planner & daily AI cost cap)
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

    // Independent Policy Engine check OUTSIDE the AI model!
    // Evaluate top-level plan AND EVERY SINGLE planned step; take the strictest decision.
    const topDecision = this.policyEngine.evaluate({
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
      const sd = this.policyEngine.evaluate({
        agentId: step.agentId,
        actionType: step.actionType,
        requiredPermissions: step.requiredPermissions,
        estimatedCostNgn: step.estimatedCostNgn,
        actorId: params.user.id,
      });
      if (RISK_ORDER[sd.riskTier] > RISK_ORDER[effectiveRiskTier]) {
        effectiveRiskTier = sd.riskTier;
      }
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

    this.db.transaction(() => {
      this.db.raw.prepare(`
        INSERT INTO tasks (
          id, workspace_id, objective, description, priority, mode, assigned_agent_id,
          status, required_permissions_json, dependencies_json, action_type, risk_tier,
          idempotency_key, estimated_cost_ngn, planner_provider, classification,
          verification_status, evidence_summary, final_outcome, error_message,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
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
      );

      const insertStep = this.db.raw.prepare(`
        INSERT INTO task_steps (
          id, task_id, step_order, title, agent_id, action_type, status, risk_tier, input_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      plan.steps.forEach((step, idx) => {
        insertStep.run(
          uid(),
          taskId,
          idx + 1,
          step.title,
          step.agentId,
          step.actionType,
          initialStatus === 'blocked' ? 'blocked' : initialStatus === 'awaiting_approval' ? 'awaiting_approval' : initialStatus === 'completed' ? 'completed' : 'queued',
          policy.riskTier,
          JSON.stringify({ description: step.description, requiredPermissions: step.requiredPermissions, estimatedCostNgn: step.estimatedCostNgn }),
        );
      });

      if (approvalId) {
        this.db.raw.prepare(`
          INSERT INTO approvals (
            id, task_id, workspace_id, requested_by_agent_id, action_type, title, summary,
            risk_tier, requires_adult_authorizer, estimated_cost_ngn, payload_json, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        `).run(
          approvalId,
          taskId,
          params.workspaceId,
          plan.primaryAgentId,
          plan.primaryActionType,
          `Approval required: ${plan.objective.slice(0, 120)}`,
          policy.reason,
          policy.riskTier,
          policy.requiresAdultAuthorizer ? 1 : 0,
          plan.estimatedCostNgn,
          JSON.stringify({ taskId, actionType: plan.primaryActionType, requiredPermissions: plan.requiredPermissions }),
          ts,
        );
      }
    });

    recordExecutionLog(this.db, {
      taskId,
      agentId: plan.primaryAgentId,
      level: initialStatus === 'blocked' ? 'warn' : 'info',
      event: `task.${initialStatus}`,
      details: { ruleId: policy.ruleId, reason: policy.reason, planner: planned.provider },
    });

    if (approvalId) {
      createNotification(this.db, {
        severity: policy.requiresAdultAuthorizer ? 'critical' : 'warning',
        title: policy.requiresAdultAuthorizer ? 'Adult Authorization Required' : 'Approval Required',
        message: `${plan.objective.slice(0, 120)} — ${policy.reason}`,
      });
    } else if (initialStatus === 'blocked') {
      createNotification(this.db, {
        severity: 'warning',
        title: 'Task Blocked by Policy',
        message: `${plan.objective.slice(0, 100)} — ${policy.reason}`,
      });
    }

    // For permitted execute tasks, advance promptly in background-style async step
    if (initialStatus === 'queued') {
      await this.executeTaskNow(taskId);
    }

    return {
      task: this.getTaskWithSteps(taskId)!,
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
      if (this.policyEngine.getKillSwitchState().active) return 0;

      const queued = this.db.raw.prepare(`
        SELECT id FROM tasks
        WHERE status = 'queued'
          AND (next_retry_at IS NULL OR next_retry_at <= ?)
        ORDER BY
          CASE priority WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'medium' THEN 3 ELSE 4 END,
          created_at ASC
        LIMIT 3
      `).all(nowIso()) as Array<{ id: string }>;

      for (const row of queued) {
        await this.executeTaskNow(row.id);
        processed += 1;
      }
    } finally {
      this.isTicking = false;
    }
    return processed;
  }

  public async executeTaskNow(taskId: string): Promise<TaskRecord> {
    const task = this.db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as unknown as TaskRow | undefined;
    if (!task) throw new Error('Task not found.');

    if (this.policyEngine.getKillSwitchState().active) {
      throw new Error('Cannot execute task while global emergency kill switch is active.');
    }
    if (task.status === 'cancelled' || task.status === 'completed' || task.status === 'blocked') {
      return this.getTaskWithSteps(taskId)!;
    }

    // Atomic claim check — prevents duplicate concurrent execution across ticks/callers
    const ts = nowIso();
    const claim = this.db.raw.prepare(
      "UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ? AND status = 'queued'",
    ).run(ts, taskId);
    if (claim.changes === 0) {
      return this.getTaskWithSteps(taskId)!;
    }
    this.db.raw.prepare(`UPDATE agents SET status = 'active', updated_at = ? WHERE id = ?`).run(ts, task.assigned_agent_id);

    const steps = this.db.raw.prepare(
      'SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_order ASC',
    ).all(taskId) as unknown as StepRow[];

    const evidenceParts: string[] = [];

    try {
      for (const step of steps) {
        // Re-verify kill switch before each step
        if (this.policyEngine.getKillSwitchState().active) {
          throw new KillSwitchError('Halted mid-execution by global emergency kill switch.');
        }

        const stepInput = JSON.parse(step.input_json || '{}') as {
          description?: string;
          requiredPermissions?: string[];
          estimatedCostNgn?: number;
        };

        // Re-evaluate policy independently before step execution — fail closed on denied OR approval-gated steps
        const stepDecision = this.policyEngine.evaluate({
          agentId: step.agent_id,
          actionType: step.action_type,
          requiredPermissions: stepInput.requiredPermissions ?? [],
          estimatedCostNgn: stepInput.estimatedCostNgn ?? 0,
          actorId: `agent:${step.agent_id}`,
        });

        if (!stepDecision.allowed || stepDecision.requiresApproval) {
          this.db.raw.prepare(
            "UPDATE task_steps SET status = 'blocked', evidence_summary = ?, completed_at = ? WHERE id = ?",
          ).run(stepDecision.reason, nowIso(), step.id);
          throw new PolicyBlockError(`Step blocked by policy: ${stepDecision.reason}`);
        }

        this.db.raw.prepare("UPDATE task_steps SET status = 'running', started_at = ? WHERE id = ?").run(nowIso(), step.id);

        const result = this.agentRunner.executeStep({
          taskId,
          agentId: step.agent_id,
          actionType: step.action_type,
          title: step.title,
          description: stepInput.description ?? '',
        });

        this.db.raw.prepare(`
          UPDATE task_steps
          SET status = 'completed', output_json = ?, evidence_summary = ?, completed_at = ?
          WHERE id = ?
        `).run(JSON.stringify(result.output), result.evidenceSummary, nowIso(), step.id);

        evidenceParts.push(`[${step.agent_id}] ${result.evidenceSummary}`);
      }

      const finalEvidence = evidenceParts.join(' | ');
      const finishTs = nowIso();
      this.db.raw.prepare(`
        UPDATE tasks
        SET status = 'completed',
            classification = 'completed_action',
            verification_status = 'verified',
            evidence_summary = ?,
            final_outcome = ?,
            error_message = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(
        finalEvidence,
        `Executed ${steps.length} verified step(s) within policy bounds. No unapproved external writes performed.`,
        finishTs,
        taskId,
      );
      this.db.raw.prepare(`UPDATE agents SET status = 'idle', updated_at = ? WHERE id = ?`).run(
        finishTs,
        task.assigned_agent_id,
      );

      recordExecutionLog(this.db, {
        taskId,
        agentId: task.assigned_agent_id,
        level: 'info',
        event: 'task.completed',
        details: { steps: steps.length, verified: true },
      });
    } catch (err) {
      const msg = (err as Error).message || 'Execution error';
      const isPolicyOrKill = err instanceof PolicyBlockError || err instanceof KillSwitchError;
      const retries = task.retry_count + 1;
      const canRetry = !isPolicyOrKill && retries <= task.max_retries;
      const backoffMs = Math.min(60_000, 1000 * 2 ** retries);
      const nextRetryAt = canRetry ? new Date(Date.now() + backoffMs).toISOString() : null;
      const failStatus: TaskStatus = isPolicyOrKill
        ? 'blocked'
        : canRetry
          ? 'queued'
          : 'failed';
      const failTs = nowIso();

      this.db.raw.prepare(`
        UPDATE tasks
        SET status = ?,
            retry_count = ?,
            next_retry_at = ?,
            classification = 'failed_action',
            verification_status = 'failed',
            error_message = ?,
            updated_at = ?
        WHERE id = ?
      `).run(failStatus, retries, nextRetryAt, msg, failTs, taskId);
      this.db.raw.prepare(`UPDATE agents SET status = 'idle', updated_at = ? WHERE id = ?`).run(
        failTs,
        task.assigned_agent_id,
      );

      recordExecutionLog(this.db, {
        taskId,
        agentId: task.assigned_agent_id,
        level: 'error',
        event: `task.${failStatus}`,
        details: { error: msg, retryCount: retries, nextRetryAt },
      });

      if (failStatus === 'failed') {
        createNotification(this.db, {
          severity: 'warning',
          title: 'Task Failed After Retries',
          message: `${task.objective.slice(0, 100)} — ${msg}`,
        });
      }
    }

    return this.getTaskWithSteps(taskId)!;
  }

  public decideApproval(params: {
    approvalId: string;
    decision: 'approved' | 'rejected';
    reason: string;
    user: PublicUser;
  }): ApprovalRecord {
    // Rejecting is always permitted during an emergency stop; approving is blocked while kill switch is active.
    if (params.decision === 'approved' && this.policyEngine.getKillSwitchState().active) {
      throw new KillSwitchError('Cannot approve actions while global emergency kill switch is active.');
    }

    const ts = nowIso();
    let requiresAdult = false;

    this.db.transaction(() => {
      const row = this.db.raw.prepare('SELECT * FROM approvals WHERE id = ?').get(params.approvalId) as unknown as
        | ApprovalRow
        | undefined;
      if (!row) throw new Error('Approval record not found.');
      if (row.status !== 'pending') throw new Error(`Approval has already been ${row.status}.`);
      requiresAdult = row.requires_adult_authorizer === 1;

      // Enforce adult authorizer restriction strictly inside atomic transaction
      if (params.decision === 'approved' && requiresAdult && !params.user.isAdultAuthorizer) {
        recordAuditEvent(this.db, {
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

      const payload = JSON.parse(row.payload_json || '{}') as { expenseId?: string };

      // Re-verify budget headroom inside BEGIN IMMEDIATE before approving financial commitments!
      if (params.decision === 'approved' && payload.expenseId) {
        const exp = this.db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(payload.expenseId) as
          | { line_item_id: string | null; amount_ngn: number; category: string }
          | undefined;
        if (exp) {
          const check = this.policyEngine.checkBudgetHeadroom(exp.category, exp.amount_ngn);
          if (!check.withinBudget) {
            throw new PolicyBlockError(
              `Budget headroom exceeded at approval time: ${check.reason}`,
            );
          }
        }
      }

      const updated = this.db.raw.prepare(`
        UPDATE approvals
        SET status = ?, decision_reason = ?, decided_by = ?, decided_at = ?
        WHERE id = ? AND status = 'pending'
      `).run(params.decision, params.reason.trim() || null, params.user.id, ts, params.approvalId);
      if (updated.changes !== 1) {
        throw new Error('Approval decision conflicted with a concurrent update.');
      }

      // Link expense updates cleanly — target EXACT line_item_id when present, else single category row
      if (payload.expenseId) {
        const exp = this.db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(payload.expenseId) as
          | { line_item_id: string | null; amount_ngn: number; category: string }
          | undefined;
        if (exp) {
          this.db.raw.prepare('UPDATE expenses SET status = ? WHERE id = ?').run(
            params.decision === 'approved' ? 'approved' : 'rejected',
            payload.expenseId,
          );
          if (params.decision === 'approved') {
            if (exp.line_item_id) {
              this.db.raw.prepare(`
                UPDATE budget_line_items
                SET committed_ngn = committed_ngn + ?
                WHERE id = ? AND budget_id = 'budget-caravan-launch'
              `).run(exp.amount_ngn, exp.line_item_id);
            } else {
              this.db.raw.prepare(`
                UPDATE budget_line_items
                SET committed_ngn = committed_ngn + ?
                WHERE category = ? AND budget_id = 'budget-caravan-launch'
              `).run(exp.amount_ngn, exp.category);
            }
          }
        }
      }

      if (row.task_id) {
        if (params.decision === 'approved') {
          this.db.raw.prepare(`
            UPDATE tasks
            SET status = 'completed',
                classification = 'completed_action',
                verification_status = 'verified',
                evidence_summary = ?,
                final_outcome = ?,
                updated_at = ?
            WHERE id = ?
          `).run(
            `Approved by ${params.user.displayName} (${params.user.role}). Note: no external payment/deploy/message was fabricated — ready for connected integration execution.`,
            `Approved with reason: ${params.reason.trim() || 'Authorized'}`,
            ts,
            row.task_id,
          );
        } else {
          this.db.raw.prepare(`
            UPDATE tasks
            SET status = 'cancelled',
                classification = 'failed_action',
                error_message = ?,
                updated_at = ?
            WHERE id = ?
          `).run(`Rejected by ${params.user.displayName}: ${params.reason.trim() || 'No reason provided'}`, ts, row.task_id);
        }
      }
    });

    recordAuditEvent(this.db, {
      actorId: params.user.id,
      actorType: 'user',
      action: `approval.${params.decision}`,
      resourceType: 'approval',
      resourceId: params.approvalId,
      outcome: 'success',
      metadata: { requiresAdultAuthorizer: requiresAdult, reason: params.reason },
    });

    const refreshed = this.db.raw.prepare('SELECT * FROM approvals WHERE id = ?').get(params.approvalId) as unknown as ApprovalRow;
    return mapApproval(refreshed);
  }

  public cancelTask(taskId: string, actorId: string): TaskRecord {
    const task = this.db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as unknown as TaskRow | undefined;
    if (!task) throw new Error('Task not found.');
    if (task.status === 'completed' || task.status === 'cancelled') {
      return this.getTaskWithSteps(taskId)!;
    }
    const ts = nowIso();
    this.db.raw.prepare("UPDATE tasks SET status = 'cancelled', error_message = 'Cancelled by user.', updated_at = ? WHERE id = ?").run(
      ts,
      taskId,
    );
    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'task.cancel',
      resourceType: 'task',
      resourceId: taskId,
      outcome: 'success',
    });
    return this.getTaskWithSteps(taskId)!;
  }

  public getTaskWithSteps(taskId: string): TaskRecord | null {
    const row = this.db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as unknown as TaskRow | undefined;
    if (!row) return null;
    const steps = this.db.raw.prepare(
      'SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_order ASC',
    ).all(taskId) as unknown as StepRow[];
    return mapTask(row, steps.map(mapStep));
  }

  public listTasks(limit = 50): TaskRecord[] {
    const rows = this.db.raw.prepare('SELECT * FROM tasks ORDER BY created_at DESC LIMIT ?').all(
      Math.min(200, limit),
    ) as unknown as TaskRow[];
    return rows.map((r) => mapTask(r));
  }

  public listApprovals(status?: string): ApprovalRecord[] {
    const rows = status
      ? this.db.raw.prepare('SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT 100').all(status)
      : this.db.raw.prepare('SELECT * FROM approvals ORDER BY created_at DESC LIMIT 100').all();
    return (rows as unknown as ApprovalRow[]).map(mapApproval);
  }

  public recordOutboundMessageIdempotent(key: string, channel: string, recipient: string): boolean {
    const existing = this.db.raw.prepare('SELECT key FROM outbound_idempotency WHERE key = ?').get(key);
    if (existing) return false;
    this.db.raw.prepare(
      'INSERT INTO outbound_idempotency (key, channel, recipient, created_at) VALUES (?, ?, ?, ?)',
    ).run(key, channel, recipient, nowIso());
    return true;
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
