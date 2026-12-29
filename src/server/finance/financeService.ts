import type { VantaDatabase } from '../db/database.js';
import { nowIso, uid } from '../db/database.js';
import type { BudgetLineItem, ExpenseRecord } from '../../shared/types.js';
import { recordAuditEvent, createNotification } from '../audit.js';
import type { PolicyEngine } from '../policy/policyEngine.js';

interface BudgetRow {
  id: string;
  workspace_id: string;
  name: string;
  currency: string;
  total_proposed_ngn: number;
  status: string;
  updated_at: string;
}

interface LineItemRow {
  id: string;
  budget_id: string;
  category: string;
  label: string;
  allocated_ngn: number;
  committed_ngn: number;
  actual_ngn: number;
  alert_threshold_pct: number;
  is_reserve: number;
  notes: string;
}

interface ExpenseRow {
  id: string;
  budget_id: string;
  line_item_id: string | null;
  category: string;
  vendor: string;
  description: string;
  amount_ngn: number;
  status: ExpenseRecord['status'];
  approval_id: string | null;
  recorded_by: string;
  created_at: string;
}

function mapLine(r: LineItemRow): BudgetLineItem {
  return {
    id: r.id,
    budgetId: r.budget_id,
    category: r.category,
    label: r.label,
    allocatedNgn: r.allocated_ngn,
    committedNgn: r.committed_ngn,
    actualNgn: r.actual_ngn,
    alertThresholdPct: r.alert_threshold_pct,
    isReserve: r.is_reserve === 1,
    notes: r.notes,
  };
}

function mapExpense(r: ExpenseRow): ExpenseRecord {
  return {
    id: r.id,
    budgetId: r.budget_id,
    lineItemId: r.line_item_id,
    category: r.category,
    vendor: r.vendor,
    description: r.description,
    amountNgn: r.amount_ngn,
    status: r.status,
    approvalId: r.approval_id,
    recordedBy: r.recorded_by,
    createdAt: r.created_at,
  };
}

export class FinanceService {
  constructor(
    private readonly db: VantaDatabase,
    private readonly policyEngine: PolicyEngine,
  ) {}

  public getOverview() {
    const budget = this.db.raw.prepare('SELECT * FROM budgets WHERE id = ?').get('budget-caravan-launch') as unknown as
      | BudgetRow
      | undefined;
    const lineRows = this.db.raw.prepare(
      'SELECT * FROM budget_line_items WHERE budget_id = ? ORDER BY is_reserve ASC, allocated_ngn DESC',
    ).all('budget-caravan-launch') as unknown as LineItemRow[];
    const expenseRows = this.db.raw.prepare(
      'SELECT * FROM expenses WHERE budget_id = ? ORDER BY created_at DESC LIMIT 100',
    ).all('budget-caravan-launch') as unknown as ExpenseRow[];

    const lines = lineRows.map(mapLine);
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

    const aiUsage = this.db.raw.prepare(`
      SELECT
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(estimated_cost_usd), 0) AS cost_usd,
        COUNT(*) AS calls,
        COALESCE(SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END), 0) AS failures
      FROM usage_records
    `).get() as {
      input_tokens: number;
      output_tokens: number;
      cost_usd: number;
      calls: number;
      failures: number;
    };

    return {
      budget: budget
        ? {
            id: budget.id,
            name: budget.name,
            currency: budget.currency,
            totalProposedNgn: budget.total_proposed_ngn,
            status: budget.status,
            updatedAt: budget.updated_at,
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
      expenses: expenseRows.map(mapExpense),
      alerts,
      aiUsage: {
        totalCalls: aiUsage.calls,
        failedCalls: aiUsage.failures,
        inputTokens: aiUsage.input_tokens,
        outputTokens: aiUsage.output_tokens,
        estimatedCostUsd: Number(aiUsage.cost_usd.toFixed(6)),
      },
      reconciliationDate: nowIso().slice(0, 10),
    };
  }

  public updateLineItem(
    lineItemId: string,
    patch: { allocatedNgn: number; alertThresholdPct?: number; notes?: string },
    actorId: string,
    canAuthorize: boolean,
  ): BudgetLineItem {
    if (!canAuthorize) {
      throw new Error('Only an authorized adult account holder can modify approved budget planning limits.');
    }
    const existing = this.db.raw.prepare('SELECT * FROM budget_line_items WHERE id = ?').get(lineItemId) as unknown as
      | LineItemRow
      | undefined;
    if (!existing) throw new Error('Budget line item not found.');

    this.db.raw.prepare(`
      UPDATE budget_line_items
      SET allocated_ngn = ?, alert_threshold_pct = ?, notes = ?
      WHERE id = ?
    `).run(
      patch.allocatedNgn,
      patch.alertThresholdPct ?? existing.alert_threshold_pct,
      patch.notes ?? existing.notes,
      lineItemId,
    );

    const totalRow = this.db.raw.prepare(
      'SELECT SUM(allocated_ngn) AS total FROM budget_line_items WHERE budget_id = ?',
    ).get(existing.budget_id) as { total: number | null };

    this.db.raw.prepare('UPDATE budgets SET total_proposed_ngn = ?, updated_at = ? WHERE id = ?').run(
      totalRow.total ?? 0,
      nowIso(),
      existing.budget_id,
    );

    recordAuditEvent(this.db, {
      actorId,
      actorType: 'user',
      action: 'budget.update_limit',
      resourceType: 'budget_line_item',
      resourceId: lineItemId,
      outcome: 'success',
      metadata: { allocatedNgn: patch.allocatedNgn },
    });

    const refreshed = this.db.raw.prepare('SELECT * FROM budget_line_items WHERE id = ?').get(lineItemId) as unknown as LineItemRow;
    return mapLine(refreshed);
  }

  public proposeExpense(
    input: {
      lineItemId?: string | null;
      category: string;
      vendor: string;
      description: string;
      amountNgn: number;
    },
    actorId: string,
  ): { expense: ExpenseRecord; approvalId: string | null; blocked: boolean; reason: string } {
    const decision = this.policyEngine.evaluate({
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
      this.db.raw.prepare(`
        INSERT INTO expenses (
          id, budget_id, line_item_id, category, vendor, description, amount_ngn, status, approval_id, recorded_by, created_at
        ) VALUES (?, 'budget-caravan-launch', ?, ?, ?, ?, ?, 'rejected', NULL, ?, ?)
      `).run(expenseId, input.lineItemId ?? null, input.category, input.vendor, input.description, input.amountNgn, actorId, ts);

      createNotification(this.db, {
        severity: 'critical',
        title: 'Budget Threshold Exceeded',
        message: decision.reason,
      });

      const expRow = this.db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId) as unknown as ExpenseRow;
      return { expense: mapExpense(expRow), approvalId: null, blocked: true, reason: decision.reason };
    }

    if (!decision.allowed) {
      throw new Error(decision.reason);
    }

    // All non-zero financial expenses ALWAYS require adult-authorizer human approval
    const approvalId = uid();
    this.db.transaction(() => {
      this.db.raw.prepare(`
        INSERT INTO approvals (
          id, task_id, workspace_id, requested_by_agent_id, action_type, title, summary,
          risk_tier, requires_adult_authorizer, estimated_cost_ngn, payload_json, status, created_at
        ) VALUES (?, NULL, 'caravan', 'finance', 'finance.commit', ?, ?, 'high', 1, ?, ?, 'pending', ?)
      `).run(
        approvalId,
        `Expense approval: ₦${input.amountNgn.toLocaleString('en-NG')} — ${input.vendor}`,
        `${input.description} (Category: ${input.category}). Planning allocation does not authorize spending.`,
        input.amountNgn,
        JSON.stringify({ expenseId, category: input.category, vendor: input.vendor, amountNgn: input.amountNgn }),
        ts,
      );

      this.db.raw.prepare(`
        INSERT INTO expenses (
          id, budget_id, line_item_id, category, vendor, description, amount_ngn, status, approval_id, recorded_by, created_at
        ) VALUES (?, 'budget-caravan-launch', ?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?)
      `).run(
        expenseId,
        input.lineItemId ?? null,
        input.category,
        input.vendor,
        input.description,
        input.amountNgn,
        approvalId,
        actorId,
        ts,
      );
    });

    createNotification(this.db, {
      severity: 'warning',
      title: 'Financial Approval Required',
      message: `Proposed expense of ₦${input.amountNgn.toLocaleString('en-NG')} to ${input.vendor} awaits adult authorizer review.`,
    });

    const expRow = this.db.raw.prepare('SELECT * FROM expenses WHERE id = ?').get(expenseId) as unknown as ExpenseRow;
    return { expense: mapExpense(expRow), approvalId, blocked: false, reason: decision.reason };
  }
}
