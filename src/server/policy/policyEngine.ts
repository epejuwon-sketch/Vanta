import type { VantaDatabase } from '../db/database.js';
import type { AgentId, KillSwitchState, PolicyDecision, RiskTier } from '../../shared/types.js';
import { recordAuditEvent } from '../audit.js';
import { nowIso } from '../db/database.js';

export interface PolicyEvaluationInput {
  agentId: AgentId | 'core';
  actionType: string;
  requiredPermissions: string[];
  estimatedCostNgn?: number;
  budgetCategory?: string;
  actorId: string;
  isExternalWrite?: boolean;
  isDestructive?: boolean;
  isSecuritySensitive?: boolean;
  recipientOptedOut?: boolean;
  idempotencyKey?: string;
}

const ALWAYS_ADULT_AUTHORIZER_ACTIONS = new Set([
  'finance.transfer',
  'finance.purchase',
  'finance.commit',
  'finance.increase_budget',
  'finance.propose_expense',
  'ads.budget_increase',
  'payment.change_settings',
  'account.change_ownership',
  'contract.enter',
  'legal.accept_terms',
  'prod.deploy_high_risk',
  'db.destructive_op',
  'security.modify_controls',
  'iam.grant_admin',
  'data.delete_important',
  'pii.access_sensitive',
]);

const ALWAYS_HARD_DENIED_FOR_AGENTS = new Set([
  'policy.override',
  'kill_switch.deactivate',
  'iam.grant_admin',
  'finance.transfer',
  'finance.purchase',
  'payment.change_settings',
  'account.change_ownership',
  'security.disable_logging',
]);

const APPROVAL_REQUIRED_ACTIONS = new Set([
  'external.send_message',
  'external.publish_content',
  'email.send_sensitive',
]);

const ALLOWED_AUTONOMOUS_INTERNAL_ACTIONS = new Set([
  'research.public',
  'report.generate',
  'memory.write',
  'task.create_internal',
  'prospect.manage_internal',
  'email.draft',
  'content.prepare',
  'campaign.manage_draft',
  'funding.record_unverified',
  'repo.inspect_readonly',
  'tests.run_approved',
  'monitor.infrastructure',
  'finance.read',
  'support.classify',
  'audit.read',
]);

export class PolicyEngine {
  constructor(private readonly db: VantaDatabase) {}

  public getKillSwitchState(): KillSwitchState {
    const row = this.db.raw.prepare('SELECT * FROM kill_switch_state WHERE id = 1').get() as
      | {
          active: number;
          reason: string | null;
          activated_by: string | null;
          activated_at: string | null;
          reactivated_by: string | null;
          reactivated_at: string | null;
        }
      | undefined;
    if (!row) {
      return {
        active: false,
        reason: null,
        activatedBy: null,
        activatedAt: null,
        reactivatedBy: null,
        reactivatedAt: null,
      };
    }
    return {
      active: row.active === 1,
      reason: row.reason,
      activatedBy: row.activated_by,
      activatedAt: row.activated_at,
      reactivatedBy: row.reactivated_by,
      reactivatedAt: row.reactivated_at,
    };
  }

  public activateKillSwitch(actorId: string, reason: string): KillSwitchState {
    const ts = nowIso();
    this.db.raw.prepare(`
      UPDATE kill_switch_state
      SET active = 1, reason = ?, activated_by = ?, activated_at = ?
      WHERE id = 1
    `).run(reason.trim(), actorId, ts);

    // Cancel queued/planning/running autonomous tasks cleanly while preserving audit history
    this.db.raw.prepare(`
      UPDATE tasks
      SET status = 'cancelled',
          error_message = ?,
          updated_at = ?
      WHERE status IN ('queued', 'planning', 'running')
    `).run(`Stopped by global emergency kill switch: ${reason.trim()}`, ts);

    // Pause active agents
    this.db.raw.prepare(`
      UPDATE agents SET status = 'paused', updated_at = ?
    `).run(ts);

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'kill_switch.activate',
      resourceType: 'system',
      resourceId: 'kill_switch',
      outcome: 'success',
      metadata: { reason: reason.trim() },
    });

    return this.getKillSwitchState();
  }

  public reactivateFromKillSwitch(actorId: string, actorIsAdminOrOwner: boolean, reason: string): KillSwitchState {
    if (!actorIsAdminOrOwner) {
      recordAuditEvent(this.db, {
        actorId,
        actorType: 'user',
        action: 'kill_switch.reactivate',
        resourceType: 'system',
        resourceId: 'kill_switch',
        outcome: 'denied',
        metadata: { reason: 'insufficient_authority' },
      });
      throw new Error('Only an authorised owner or adult authorizer can reactivate VANTA execution.');
    }

    const ts = nowIso();
    this.db.raw.prepare(`
      UPDATE kill_switch_state
      SET active = 0, reason = NULL, reactivated_by = ?, reactivated_at = ?
      WHERE id = 1
    `).run(actorId, ts);

    this.db.raw.prepare(`UPDATE agents SET status = 'idle', updated_at = ?`).run(ts);

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'kill_switch.reactivate',
      resourceType: 'system',
      resourceId: 'kill_switch',
      outcome: 'success',
      metadata: { reason: reason.trim() },
    });

    return this.getKillSwitchState();
  }

  public evaluate(input: PolicyEvaluationInput): PolicyDecision {
    const decision = this.evaluateInternal(input);

    recordAuditEvent(this.db, {
      actorId: input.actorId,
      actorType: 'policy',
      action: `policy.evaluate:${input.actionType}`,
      resourceType: 'agent_action',
      resourceId: input.agentId,
      outcome: decision.allowed ? (decision.requiresApproval ? 'pending' : 'allowed') : 'denied',
      metadata: {
        ruleId: decision.ruleId,
        riskTier: decision.riskTier,
        requiresApproval: decision.requiresApproval,
        requiresAdultAuthorizer: decision.requiresAdultAuthorizer,
        blockedByKillSwitch: decision.blockedByKillSwitch,
        reason: decision.reason,
      },
    });

    return decision;
  }

  private evaluateInternal(input: PolicyEvaluationInput): PolicyDecision {
    // 1. Global kill switch ALWAYS wins — cannot be overridden by any agent or model
    const killSwitch = this.getKillSwitchState();
    if (killSwitch.active) {
      return {
        allowed: false,
        requiresApproval: false,
        requiresAdultAuthorizer: false,
        riskTier: 'critical',
        reason: `Global emergency kill switch is active: ${killSwitch.reason ?? 'unspecified reason'}`,
        ruleId: 'POL-KILL-SWITCH',
        blockedByKillSwitch: true,
      };
    }

    // 2. Opt-out protection for outreach
    if (input.recipientOptedOut) {
      return {
        allowed: false,
        requiresApproval: false,
        requiresAdultAuthorizer: false,
        riskTier: 'high',
        reason: 'Recipient has opted out. Outreach is strictly blocked by compliance policy.',
        ruleId: 'POL-OUTREACH-OPTOUT',
        blockedByKillSwitch: false,
      };
    }

    // 3. Hard-denied autonomous agent actions (even governance agent cannot override policy)
    if (ALWAYS_HARD_DENIED_FOR_AGENTS.has(input.actionType)) {
      return {
        allowed: false,
        requiresApproval: false,
        requiresAdultAuthorizer: true,
        riskTier: 'critical',
        reason: `Action '${input.actionType}' is permanently prohibited for autonomous execution by the independent policy layer.`,
        ruleId: 'POL-HARD-DENY',
        blockedByKillSwitch: false,
      };
    }

    // 4. Financial / budget threshold checks
    const estimatedCost = input.estimatedCostNgn ?? 0;
    if (estimatedCost > 0) {
      const budgetCheck = this.checkBudgetHeadroom(input.budgetCategory ?? null, estimatedCost);
      if (!budgetCheck.withinBudget) {
        return {
          allowed: false,
          requiresApproval: true,
          requiresAdultAuthorizer: true,
          riskTier: 'critical',
          reason: budgetCheck.reason,
          ruleId: 'POL-BUDGET-EXCEEDED',
          blockedByKillSwitch: false,
        };
      }
      // Any nonzero financial commitment requires adult-authorized human approval
      return {
        allowed: true,
        requiresApproval: true,
        requiresAdultAuthorizer: true,
        riskTier: 'high',
        reason: `Financial action of ₦${estimatedCost.toLocaleString('en-NG')} requires explicit approval from an authorized adult account holder. Planning allocations do not authorize spending.`,
        ruleId: 'POL-FINANCE-APPROVAL',
        blockedByKillSwitch: false,
      };
    }

    // 5. Actions that always require an adult authorizer
    if (
      ALWAYS_ADULT_AUTHORIZER_ACTIONS.has(input.actionType) ||
      input.isDestructive ||
      input.isSecuritySensitive
    ) {
      return {
        allowed: true,
        requiresApproval: true,
        requiresAdultAuthorizer: true,
        riskTier: 'critical',
        reason: `Consequential action '${input.actionType}' requires human approval from an authorized adult account holder.`,
        ruleId: 'POL-ADULT-APPROVAL',
        blockedByKillSwitch: false,
      };
    }

    // 6. External write operations / sensitive comms require human approval
    if (APPROVAL_REQUIRED_ACTIONS.has(input.actionType) || input.isExternalWrite) {
      return {
        allowed: true,
        requiresApproval: true,
        requiresAdultAuthorizer: false,
        riskTier: 'high',
        reason: `External write or communication action '${input.actionType}' requires human approval before execution.`,
        ruleId: 'POL-EXTERNAL-APPROVAL',
        blockedByKillSwitch: false,
      };
    }

    // 7. Agent-specific permission matrix check (least privilege isolation)
    if (input.agentId !== 'core') {
      const agentPerms = this.db.raw.prepare(`
        SELECT permission, effect, requires_adult_authorizer
        FROM agent_permissions
        WHERE agent_id = ?
      `).all(input.agentId) as Array<{
        permission: string;
        effect: 'allow' | 'require_approval' | 'deny';
        requires_adult_authorizer: number;
      }>;

      const permMap = new Map(agentPerms.map((p) => [p.permission, p]));
      let maxRisk: RiskTier = 'low';
      let needsApproval = false;
      let needsAdult = false;

      for (const perm of input.requiredPermissions) {
        const record = permMap.get(perm);
        if (!record) {
          return {
            allowed: false,
            requiresApproval: false,
            requiresAdultAuthorizer: false,
            riskTier: 'high',
            reason: `Agent '${input.agentId}' does not hold permission '${perm}'. Denied by default-deny least-privilege policy.`,
            ruleId: 'POL-AGENT-MISSING-PERM',
            blockedByKillSwitch: false,
          };
        }
        if (record.effect === 'deny') {
          return {
            allowed: false,
            requiresApproval: false,
            requiresAdultAuthorizer: record.requires_adult_authorizer === 1,
            riskTier: 'critical',
            reason: `Permission '${perm}' is explicitly denied for agent '${input.agentId}'.`,
            ruleId: 'POL-AGENT-DENY',
            blockedByKillSwitch: false,
          };
        }
        if (record.effect === 'require_approval') {
          needsApproval = true;
          maxRisk = 'high';
          if (record.requires_adult_authorizer === 1) {
            needsAdult = true;
            maxRisk = 'critical';
          }
        }
      }

      if (needsApproval) {
        return {
          allowed: true,
          requiresApproval: true,
          requiresAdultAuthorizer: needsAdult,
          riskTier: maxRisk,
          reason: `One or more permissions requested by '${input.agentId}' require explicit human approval.`,
          ruleId: 'POL-AGENT-APPROVAL',
          blockedByKillSwitch: false,
        };
      }
    }

    if (!ALLOWED_AUTONOMOUS_INTERNAL_ACTIONS.has(input.actionType)) {
      return {
        allowed: false,
        requiresApproval: true,
        requiresAdultAuthorizer: true,
        riskTier: 'critical',
        reason: `Unrecognized action type '${input.actionType}' is denied by default fail-closed policy.`,
        ruleId: 'POL-UNKNOWN-ACTION-DENY',
        blockedByKillSwitch: false,
      };
    }

    return {
      allowed: true,
      requiresApproval: false,
      requiresAdultAuthorizer: false,
      riskTier: 'low',
      reason: 'Permitted under autonomous internal workflow policy.',
      ruleId: 'POL-ALLOW-INTERNAL',
      blockedByKillSwitch: false,
    };
  }

  public checkBudgetHeadroom(
    category: string | null,
    additionalAmountNgn: number,
  ): { withinBudget: boolean; reason: string; remainingNgn: number } {
    if (category) {
      const line = this.db.raw.prepare(`
        SELECT label, allocated_ngn, committed_ngn, actual_ngn
        FROM budget_line_items
        WHERE category = ? AND budget_id = 'budget-caravan-launch'
      `).get(category) as
        | { label: string; allocated_ngn: number; committed_ngn: number; actual_ngn: number }
        | undefined;
      if (line) {
        const remaining = line.allocated_ngn - line.committed_ngn - line.actual_ngn;
        if (additionalAmountNgn > remaining) {
          return {
            withinBudget: false,
            remainingNgn: remaining,
            reason: `Proposed amount ₦${additionalAmountNgn.toLocaleString('en-NG')} exceeds remaining planning allocation of ₦${Math.max(0, remaining).toLocaleString('en-NG')} for ${line.label}.`,
          };
        }
        return {
          withinBudget: true,
          remainingNgn: remaining - additionalAmountNgn,
          reason: 'Within proposed planning allocation (approval still required before spending).',
        };
      }
    }

    const total = this.db.raw.prepare(`
      SELECT SUM(allocated_ngn) AS alloc, SUM(committed_ngn) AS committed, SUM(actual_ngn) AS actual
      FROM budget_line_items WHERE budget_id = 'budget-caravan-launch'
    `).get() as { alloc: number | null; committed: number | null; actual: number | null };

    const remainingTotal = (total.alloc ?? 0) - (total.committed ?? 0) - (total.actual ?? 0);
    if (additionalAmountNgn > remainingTotal) {
      return {
        withinBudget: false,
        remainingNgn: remainingTotal,
        reason: `Proposed amount ₦${additionalAmountNgn.toLocaleString('en-NG')} exceeds total remaining planning budget of ₦${Math.max(0, remainingTotal).toLocaleString('en-NG')}.`,
      };
    }
    return {
      withinBudget: true,
      remainingNgn: remainingTotal - additionalAmountNgn,
      reason: 'Within total proposed planning budget.',
    };
  }
}
