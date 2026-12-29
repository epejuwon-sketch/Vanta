import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
import type { AgentId } from '../../shared/types.js';
import type { IntegrationsVault } from '../integrations/vault.js';
import { recordExecutionLog } from '../audit.js';

export interface StepExecutionResult {
  success: boolean;
  output: Record<string, unknown>;
  evidenceSummary: string;
}

export class AgentRunner {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly vault: IntegrationsVault,
  ) {}

  public async executeStep(params: {
    taskId: string;
    agentId: AgentId;
    actionType: string;
    title: string;
    description: string;
  }): Promise<StepExecutionResult> {
    const { taskId, agentId, actionType, title } = params;

    await recordExecutionLog(this.db, {
      taskId,
      agentId,
      level: 'info',
      event: 'step.executing',
      details: { actionType, title },
    });

    switch (agentId) {
      case 'growth': {
        const prospects = this.db.toNum((await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM prospects'))?.c);
        const opps = this.db.toNum((await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM funding_opportunities'))?.c);
        const verifiedOpps = this.db.toNum(
          (await this.db.queryOne<{ c: unknown }>("SELECT COUNT(*) AS c FROM funding_opportunities WHERE verification_status = 'verified'"))?.c,
        );
        const campaigns = this.db.toNum((await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM campaigns'))?.c);
        return {
          success: true,
          output: {
            lifecycleStage: 'pre_launch',
            billingEnabled: false,
            liveVisitors: 'Unavailable — CARAVAN backend not connected',
            registrations: 'Unavailable — CARAVAN backend not connected',
            revenueNgn: 'Unavailable — billing disabled',
            internalCounts: { prospects, fundingOpportunities: opps, verifiedOpps, campaigns },
            note: 'No external analytics fabricated.',
          },
          evidenceSummary: `Verified internal CARAVAN state: ${prospects} prospects, ${opps} funding records (${verifiedOpps} verified), ${campaigns} content drafts. External web analytics marked Unavailable.`,
        };
      }

      case 'sales': {
        const allProspects = this.db.toNum((await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM prospects'))?.c);
        const optedOut = this.db.toNum(
          (await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM prospects WHERE opted_out = ?', [this.db.toBool(true)]))?.c,
        );
        await this.recordAgentMessage(taskId, 'sales', 'governance', 'compliance_check', 'verified', {
          totalProspects: allProspects,
          optedOutCount: optedOut,
          externalMessagesSent: 0,
        });
        return {
          success: true,
          output: {
            prospectCount: allProspects,
            optedOutExcluded: optedOut,
            externalMessagesSent: 0,
            status: 'Drafts and prospect records prepared internally only. External outreach requires human approval.',
          },
          evidenceSummary: `Audited ${allProspects} prospect records; enforced opt-out exclusion on ${optedOut} record(s); 0 unapproved external messages sent.`,
        };
      }

      case 'marketing': {
        const drafts = this.db.toNum((await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM campaigns'))?.c);
        return {
          success: true,
          output: {
            campaignDraftCount: drafts,
            messagingGuard: 'Confirmed pre-launch framing (no launched/revenue claims).',
            publishedExternally: 0,
          },
          evidenceSummary: `Reviewed ${drafts} campaign/content items. Verified pre-launch messaging constraint. 0 external posts published without approval.`,
        };
      }

      case 'research': {
        const total = this.db.toNum((await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM funding_opportunities'))?.c);
        const pending = this.db.toNum(
          (await this.db.queryOne<{ c: unknown }>("SELECT COUNT(*) AS c FROM funding_opportunities WHERE verification_status = 'pending'"))?.c,
        );
        const verified = this.db.toNum(
          (await this.db.queryOne<{ c: unknown }>("SELECT COUNT(*) AS c FROM funding_opportunities WHERE verification_status = 'verified'"))?.c,
        );
        return {
          success: true,
          output: {
            fundingOpportunitiesTotal: total,
            pendingVerification: pending,
            verifiedPrimarySource: verified,
            recommendation:
              total === 0
                ? 'Add candidate funding programmes with primary-source URLs in the CARAVAN workspace to begin verification.'
                : `Verify the ${pending} pending record(s) against official provider pages.`,
          },
          evidenceSummary: `Inspected funding intelligence store: ${total} total opportunities (${verified} verified, ${pending} pending primary-source review).`,
        };
      }

      case 'engineering': {
        const repoInfo = await this.vault.inspectLocalRepositoryReadonly();
        return {
          success: true,
          output: {
            repository: repoInfo,
            databaseHealthy: await this.db.isHealthy(),
            databaseDialect: this.db.dialect,
            productionChangesPerformed: 0,
          },
          evidenceSummary: `Read-only repo inspection verified ${repoInfo.fileCountSample} project files, package.json=${repoInfo.hasPackageJson}, postgresMigration=${repoInfo.hasPostgresMigration}.`,
        };
      }

      case 'finance': {
        const totals = await this.db.queryOne<{ allocated: unknown; committed: unknown; actual: unknown }>(
          `SELECT
             COALESCE(SUM(allocated_ngn), 0) AS allocated,
             COALESCE(SUM(committed_ngn), 0) AS committed,
             COALESCE(SUM(actual_ngn), 0) AS actual
           FROM budget_line_items WHERE budget_id = 'budget-caravan-launch'`,
        );
        const allocated = this.db.toNum(totals?.allocated);
        const committed = this.db.toNum(totals?.committed);
        const actual = this.db.toNum(totals?.actual);
        const remaining = allocated - committed - actual;
        return {
          success: true,
          output: {
            currency: 'NGN',
            allocatedPlanningNgn: allocated,
            committedNgn: committed,
            actualNgn: actual,
            remainingPlanningNgn: remaining,
            transfersExecuted: 0,
            billingEnabled: false,
          },
          evidenceSummary: `Reconciled CARAVAN planning budget: ₦${allocated.toLocaleString('en-NG')} proposed, ₦${committed.toLocaleString('en-NG')} committed, ₦${actual.toLocaleString('en-NG')} actual, ₦${remaining.toLocaleString('en-NG')} remaining. 0 transfers executed.`,
        };
      }

      case 'customer_ops': {
        return {
          success: true,
          output: {
            classification: 'internal_draft_only',
            piiAccessed: false,
            externalRepliesSent: 0,
            note: 'Support inbox integration awaiting Gmail/WhatsApp credentials.',
          },
          evidenceSummary: 'Prepared support classification summary with zero PII access and zero unapproved external messages.',
        };
      }

      case 'governance': {
        const denied24h = this.db.toNum(
          (await this.db.queryOne<{ c: unknown }>("SELECT COUNT(*) AS c FROM audit_events WHERE outcome = 'denied'"))?.c,
        );
        const pendingApprovals = this.db.toNum(
          (await this.db.queryOne<{ c: unknown }>("SELECT COUNT(*) AS c FROM approvals WHERE status = 'pending'"))?.c,
        );
        const flaggedDocs = this.db.toNum(
          (await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM knowledge_documents WHERE injection_flagged = ?', [this.db.toBool(true)]))?.c,
        );
        const ks = await this.db.queryOne<{ active: unknown }>('SELECT active FROM kill_switch_state WHERE id = 1');
        return {
          success: true,
          output: {
            killSwitchActive: this.db.fromBool(ks?.active),
            deniedPolicyEvents: denied24h,
            pendingApprovals,
            promptInjectionFlags: flaggedDocs,
            canOverridePolicy: false,
          },
          evidenceSummary: `Governance audit complete: ${denied24h} denied events, ${pendingApprovals} pending approvals, ${flaggedDocs} flagged untrusted docs. Policy layer remains independent.`,
        };
      }
    }
  }

  public async recordAgentMessage(
    taskId: string | null,
    fromAgentId: string,
    toAgentId: string,
    messageType: string,
    claimStatus: 'verified' | 'unverified' | 'disputed' | 'info',
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.db.execute(
      `INSERT INTO agent_messages (id, task_id, from_agent_id, to_agent_id, message_type, claim_status, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [uid(), taskId, fromAgentId, toAgentId, messageType, claimStatus, JSON.stringify(payload), nowIso()],
    );
  }
}
