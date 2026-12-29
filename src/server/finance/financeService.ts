import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
import type { BudgetLineItem, ExpenseRecord } from '../../shared/types.js';
import { recordAuditEvent, createNotification } from '../audit.js';
import type { PolicyEngine } from '../policy/policyEngine.js';

interface BudgetRow {
  id: string;
  workspace_id: string;
  name: string;
  currency: string;
  total_proposed_ngn: unknown;
  status: string;
  updated_at: unknown;
}

interface LineItemRow {
  id: string;
  budget_id: string;
  category: string;
  label: string;
  allocated_ngn: unknown;
  committed_ngn: unknown;
  actual_ngn: unknown;
  alert_threshold_pct: unknown;
  is_reserve: unknown;
  notes: string;
}

interface ExpenseRow {
  id: string;
  budget_id: string;
  line_item_id: string | null;
  category: string;
  vendor: string;
  description: string;
  amount_ngn: unknown;
  status: ExpenseRecord['status'];
  approval_id: string | null;
  recorded_by: string;
  created_at: unknown;
}

export class FinanceService {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly policyEngine: PolicyEngine,
  ) {}

  private mapLine(r: LineItemRow): BudgetLineItem {
    return {
      id: r.id,
      budgetId: r.budget_id,
      category: r.category,
      label: r.label,
      allocatedNgn: this.db.toNum(r.allocated_ngn),
      committedNgn: this.db.toNum(r.committed_ngn),
      actualNgn: this.db.toNum(r.actual_ngn),
      alertThresholdPct: this.db.toNum(r.alert_threshold_pct),
      isReserve: this.db.fromBool(r.is_reserve),
      notes: r.notes,
    };
  }

  private mapExpense(r: ExpenseRow): ExpenseRecord {
    return {
      id: r.id,
      budgetId: r.budget_id,
      lineItemId: r.line_item_id,
      category: r.category,
      vendor: r.vendor,
      description: r.description,
      amountNgn: this.db.toNum(r.amount_ngn),
      status: r.status,
      approvalId: r.approval_id,
      recordedBy: r.recorded_by,
      createdAt: this.db.toIso(r.created_at) ?? nowIso(),
    };
  }

  public async getOverview() {
    const budget = await this.db.queryOne<BudgetRow>('SELECT * FROM budgets WHERE id = ?', ['budget-caravan-launch']);
    const lineRows = await this.db.query<LineItemRow>(
      'SELECT * FROM budget_line_items WHERE budget_id = ? ORDER BY is_reserve ASC, allocated_ngn DESC',
      ['budget-caravan-launch'],
    );
    const expenseRows = await this.db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE budget_id = ? ORDER BY created_at DESC LIMIT 100',
      ['budget-caravan-launch'],
    );

    const lines = lineRows.map((r) => this.mapLine(r));
    const allocatedNgn = lines.reduce((sum, l) => sum + l.allocatedNgn, 0);
    const committedNgn = lines.reduce((sum, l) => sum + l.committedNgn, 0);
    const actualNgn = lines.reduce((sum, l) => sum + l.actualNgn, 0);
    const remainingNgn = allocatedNgn - committedNgn - actualNgn;

    const alerts: Array<{ severity: 'warning' | 'critical'; category: string; message: string }> = [];
    for (const l of lines) {
      const used = l.committedNgn + l.actualNgn;
      const pct = l.allocatedNgn > 0 ? (used / l.allocatedNgn) * 100 : used > 0 ? 100 : 0;
      if (pct >= 100) {
        alerts.push({
          severity: 'critical',
          category: l.category,
          message: `${l.label} has reached or exceeded 100% of its ₦${l.allocatedNgn.toLocaleString('en-NG')} planning limit.`,
        });
      } else if (pct >= l.alertThresholdPct) {
        alerts.push({
          severity: 'warning',
          category: l.category,
          message: `${l.label} is at ${pct.toFixed(0)}% of its ₦${l.allocatedNgn.toLocaleString('en-NG')} planning limit.`,
        });
      }
    }

    const aiUsage = await this.db.queryOne<{
      input_tokens: unknown;
      output_tokens: unknown;
      cost_usd: unknown;
      calls: unknown;
      failures: unknown;
    }>(
      `SELECT
         COALESCE(SUM(input_tokens), 0) AS input_tokens,
         COALESCE(SUM(output_tokens), 0) AS output_tokens,
         COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
         COUNT(*) AS calls,
         COALESCE(SUM(CASE WHEN success = ? THEN 1 ELSE 0 END), 0) AS failures
       FROM usage_records`,
      [this.db.toBool(false)],
    );

    return {
      budget: budget
        ? {
            id: budget.id,
            name: budget.name,
            currency: budget.currency,
            totalProposedNgn: this.db.toNum(budget.total_proposed_ngn),
            status: budget.status,
            updatedAt: this.db.toIso(budget.updated_at),
          }
        : null,
      totals: {
        allocatedNgn,
        committedNgn,
        actualNgn,
        remainingNgn,
        projectedNgn: committedNgn + actualNgn,
      },
      billingEnabled: false,
      revenueStatus: 'Unavailable — CARAVAN is pre-launch with billing disabled.',
      costPerAcquisition: null,
      lineItems: lines,
      expenses: expenseRows.map((r) => this.mapExpense(r)),
      alerts,
      aiUsage: {
        totalCalls: this.db.toNum(aiUsage?.calls),
        failedCalls: this.db.toNum(aiUsage?.failures),
        inputTokens: this.db.toNum(aiUsage?.input_tokens),
        outputTokens: this.db.toNum(aiUsage?.output_tokens),
        estimatedCostUsd: Number(this.db.toNum(aiUsage?.cost_usd).toFixed(6)),
      },
      reconciliationDate: nowIso().slice(0, 10),
    };
  }

  public async updateLineItem(
    lineItemId: string,
    patch: { allocatedNgn: number; alertThresholdPct?: number; notes?: string },
    actorId: string,
    canAuthorize: boolean,
  ): Promise<BudgetLineItem> {
    if (!canAuthorize) {
      throw new Error('Only an authorized adult account holder can modify approved budget planning limits.');
    }

    return this.db.transaction(async (tx) => {
      const existing = await tx.queryOne<LineItemRow>('SELECT * FROM budget_line_items WHERE id = ?', [lineItemId]);
      if (!existing) throw new Error('Budget line item not found.');

      await tx.execute(
        `UPDATE budget_line_items
         SET allocated_ngn = ?, alert_threshold_pct = ?, notes = ?
         WHERE id = ?`,
        [
          patch.allocatedNgn,
          patch.alertThresholdPct ?? tx.toNum(existing.alert_threshold_pct),
          patch.notes ?? existing.notes,
          lineItemId,
        ],
      );

      const totalRow = await tx.queryOne<{ total: unknown }>(
        'SELECT SUM(allocated_ngn) AS total FROM budget_line_items WHERE budget_id = ?',
        [existing.budget_id],
      );

      await tx.execute('UPDATE budgets SET total_proposed_ngn = ?, updated_at = ? WHERE id = ?', [
        tx.toNum(totalRow?.total),
        nowIso(),
        existing.budget_id,
      ]);

      await recordAuditEvent(tx, {
        actorId,
        actorType: 'user',
        action: 'budget.update_limit',
        resourceType: 'budget_line_item',
        resourceId: lineItemId,
        outcome: 'success',
        metadata: { allocatedNgn: patch.allocatedNgn },
      });

      const refreshed = await tx.queryOne<LineItemRow>('SELECT * FROM budget_line_items WHERE id = ?', [lineItemId]);
      return this.mapLine(refreshed!);
    });
  }

  public async proposeExpense(
    input: {
      lineItemId?: string | null;
      category: string;
      vendor: string;
      description: string;
      amountNgn: number;
    },
    actorId: string,
  ): Promise<{ expense: ExpenseRecord; approvalId: string | null; blocked: boolean; reason: string }> {
    const decision = await this.policyEngine.evaluate({
      agentId: 'finance',
      actionType: 'finance.propose_expense',
      requiredPermissions: ['finance.propose_expense'],
      estimatedCostNgn: input.amountNgn,
      budgetCategory: input.category,
      actorId,
    });

    const expenseId = uid();
    const ts = nowIso();

    if (!decision.allowed && decision.ruleId === 'POL-BUDGET-EXCEEDED') {
      await this.db.execute(
        `INSERT INTO expenses (
           id, budget_id, line_item_id, category, vendor, description, amount_ngn, status, approval_id, recorded_by, created_at
         ) VALUES (?, 'budget-caravan-launch', ?, ?, ?, ?, ?, 'rejected', NULL, ?, ?)`,
        [expenseId, input.lineItemId ?? null, input.category, input.vendor, input.description, input.amountNgn, actorId, ts],
      );

      await createNotification(this.db, {
        severity: 'critical',
        title: 'Budget Threshold Exceeded',
        message: decision.reason,
      });

      const expRow = await this.db.queryOne<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [expenseId]);
      return { expense: this.mapExpense(expRow!), approvalId: null, blocked: true, reason: decision.reason };
    }

    if (!decision.allowed) {
      throw new Error(decision.reason);
    }

    const approvalId = uid();
    await this.db.transaction(async (tx) => {
      await tx.execute(
        `INSERT INTO approvals (
           id, task_id, workspace_id, requested_by_agent_id, action_type, title, summary,
           risk_tier, requires_adult_authorizer, estimated_cost_ngn, payload_json, status, created_at
         ) VALUES (?, NULL, 'caravan', 'finance', 'finance.commit', ?, ?, 'high', ?, ?, ?, 'pending', ?)`,
        [
          approvalId,
          `Expense approval: ₦${input.amountNgn.toLocaleString('en-NG')} — ${input.vendor}`,
          `${input.description} (Category: ${input.category}). Planning allocation does not authorize spending.`,
          tx.toBool(true),
          input.amountNgn,
          JSON.stringify({ expenseId, category: input.category, vendor: input.vendor, amountNgn: input.amountNgn }),
          ts,
        ],
      );

      await tx.execute(
        `INSERT INTO expenses (
           id, budget_id, line_item_id, category, vendor, description, amount_ngn, status, approval_id, recorded_by, created_at
         ) VALUES (?, 'budget-caravan-launch', ?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?)`,
        [
          expenseId,
          input.lineItemId ?? null,
          input.category,
          input.vendor,
          input.description,
          input.amountNgn,
          approvalId,
          actorId,
          ts,
        ],
      );
    });

    await createNotification(this.db, {
      severity: 'warning',
      title: 'Financial Approval Required',
      message: `Proposed expense of ₦${input.amountNgn.toLocaleString('en-NG')} to ${input.vendor} awaits adult authorizer review.`,
    });

    const expRow = await this.db.queryOne<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [expenseId]);
    return { expense: this.mapExpense(expRow!), approvalId, blocked: false, reason: decision.reason };
  }
}
