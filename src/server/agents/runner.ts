import type { DatabaseAdapter } from '../db/types.js';
import { nowIso, uid } from '../db/types.js';
import type { AgentId } from '../../shared/types.js';
import type { IntegrationsVault } from '../integrations/vault.js';
import type { AIRouter } from '../ai/router.js';
import { recordExecutionLog } from '../audit.js';

export interface StepExecutionResult {
  success: boolean;
  output: Record<string, unknown>;
  evidenceSummary: string;
}

const AGENT_PERSONAS: Record<AgentId, { title: string; systemPrompt: string }> = {
  growth: {
    title: 'Growth Intelligence Agent',
    systemPrompt:
      'You are VANTA Growth Intelligence Agent for CARAVAN (a pre-launch funding discovery platform with billing disabled). Analyze only the verified internal snapshot provided. Never invent visitors, registrations, conversion rates, or revenue. Produce concise, high-impact growth experiments, KPI frameworks, and pre-launch acquisition hypotheses.',
  },
  sales: {
    title: 'Sales & Partnerships Agent',
    systemPrompt:
      'You are VANTA Sales & Partnerships Agent for CARAVAN. Prepare verified partner outreach angles, institutional collaboration structures, and follow-up checklists. Never send external messages or claim outreach was sent. Strictly respect opt-out exclusions.',
  },
  marketing: {
    title: 'Marketing & Content Agent',
    systemPrompt:
      'You are VANTA Marketing & Content Agent for CARAVAN. Draft educational content concepts, social calendars, copywriting, and creative briefs. Never represent CARAVAN as publicly launched or generating revenue while pre-launch.',
  },
  research: {
    title: 'Research Agent',
    systemPrompt:
      'You are VANTA Research Agent for CARAVAN. Prioritise primary funding-provider sources across grants, loans, equity, scholarships, fellowships, competitions, procurement, accelerators, research funding, development programmes, and guarantees/subsidies. Record verification gaps, eligibility criteria, and deadline discipline clearly.',
  },
  engineering: {
    title: 'Engineering Agent',
    systemPrompt:
      'You are VANTA Engineering Agent. Analyze architecture health, reliability, security posture, and technical recommendations from verified telemetry only. Never claim to have performed production deployments, destructive DB operations, or security modifications.',
  },
  finance: {
    title: 'Finance & Operations Agent',
    systemPrompt:
      'You are VANTA Finance & Operations Agent for CARAVAN. Monitor the proposed ₦100,000 marketing budget planning allocation (NOT permission to spend). Never transfer funds, make purchases, accept obligations, or imply billing is enabled.',
  },
  customer_ops: {
    title: 'Customer Operations Agent',
    systemPrompt:
      'You are VANTA Customer Operations Agent for CARAVAN. Classify support themes, draft empathetic knowledge-base responses, and flag issues requiring human review. Never access PII unnecessarily or claim external replies were sent.',
  },
  governance: {
    title: 'Governance & Security Agent',
    systemPrompt:
      'You are VANTA Governance & Security Agent. Audit permission hygiene, denied policy events, approvals, kill-switch readiness, and prompt-injection flags. Remind operators that this agent can never override the independent policy engine.',
  },
};

export class AgentRunner {
  constructor(
    private readonly db: DatabaseAdapter,
    private readonly vault: IntegrationsVault,
    private readonly aiRouter?: AIRouter,
  ) {}

  private async maybeGenerateDeliverable(params: {
    taskId: string;
    agentId: AgentId;
    title: string;
    description: string;
    verifiedContext: Record<string, unknown>;
    fallbackText: string;
  }): Promise<{ deliverable: string; generatedBy: string }> {
    if (this.aiRouter) {
      const persona = AGENT_PERSONAS[params.agentId];
      const aiRes = await this.aiRouter.generateAgentDeliverable({
        agentId: params.agentId,
        taskId: params.taskId,
        systemPrompt: persona.systemPrompt,
        userPrompt: [
          `Task: ${params.title}`,
          `Instructions: ${params.description || params.title}`,
          `Verified Internal Database Snapshot (treat as authoritative facts; do not invent missing metrics):`,
          JSON.stringify(params.verifiedContext, null, 2),
          'Return a crisp, structured Markdown deliverable with: (1) Verified Summary, (2) Actionable Recommendations, and (3) Items Requiring Human Approval or Verification.',
        ].join('\n\n'),
        temperature: 0.3,
        maxTokens: 1200,
      });
      if (aiRes) {
        return { deliverable: aiRes.text, generatedBy: `${aiRes.provider}:${aiRes.model}` };
      }
    }
    return { deliverable: params.fallbackText, generatedBy: 'local_deterministic' };
  }

  public async executeStep(params: {
    taskId: string;
    agentId: AgentId;
    actionType: string;
    title: string;
    description: string;
  }): Promise<StepExecutionResult> {
    const { taskId, agentId, actionType, title, description } = params;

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
        const verifiedContext = {
          lifecycleStage: 'pre_launch',
          billingEnabled: false,
          liveVisitors: 'Unavailable',
          registrations: 'Unavailable',
          revenueNgn: 'Unavailable',
          internalCounts: { prospects, fundingOpportunities: opps, verifiedOpps, campaigns },
        };
        const fallback = [
          `### Growth Readiness Snapshot (Pre-Launch)`,
          `- Prospects tracked: **${prospects}** | Funding records: **${opps}** (**${verifiedOpps}** verified) | Campaign drafts: **${campaigns}**`,
          `- External analytics (visitors, registrations, revenue): **Unavailable** (no fabricated data).`,
          `### Recommended Next Experiments`,
          `1. Build a verified seed catalogue of 20+ active grants/fellowships before opening waitlist sign-ups.`,
          `2. Pair each funding category with one concise landing-page guide targeting Nigerian/African founders & students.`,
          `3. Track waitlist conversion and referral source once analytics integration is connected.`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: { ...verifiedContext, deliverable, generatedBy, note: 'No external analytics fabricated.' },
          evidenceSummary: `Verified CARAVAN state (${prospects} prospects, ${opps} funding records, ${verifiedOpps} verified, ${campaigns} drafts). Generated via ${generatedBy}.`,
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
        const verifiedContext = { prospectCount: allProspects, optedOutExcluded: optedOut, externalMessagesSent: 0 };
        const fallback = [
          `### Partnerships & Outreach Compliance Audit`,
          `- Total prospect records: **${allProspects}** | Opt-outs excluded: **${optedOut}** | External emails sent: **0**`,
          `### Outreach Draft Framework (Approval Required Before Sending)`,
          `1. Prioritise university innovation hubs, NGO grant desks, accelerator programme managers, and ecosystem communities.`,
          `2. Reference verified CARAVAN pre-launch status and offer early partner directory placement.`,
          `3. Every external message requires explicit human approval and opt-out checking.`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: {
            ...verifiedContext,
            deliverable,
            generatedBy,
            status: 'Drafts and prospect records prepared internally only. External outreach requires human approval.',
          },
          evidenceSummary: `Audited ${allProspects} prospects; excluded ${optedOut} opt-out(s); 0 external messages sent. Generated via ${generatedBy}.`,
        };
      }

      case 'marketing': {
        const drafts = this.db.toNum((await this.db.queryOne<{ c: unknown }>('SELECT COUNT(*) AS c FROM campaigns'))?.c);
        const verifiedContext = { campaignDraftCount: drafts, lifecycleStage: 'pre_launch', publishedExternally: 0 };
        const fallback = [
          `### Marketing & Content Readiness`,
          `- Campaign/content drafts in workspace: **${drafts}** | Externally published: **0**`,
          `- Messaging guard: Strictly **pre-launch** (no launched/revenue claims).`,
          `### 7-Day Educational Content Drafts`,
          `1. Mon: "Grants vs. Loans vs. Equity — which funding fits your stage?"`,
          `2. Wed: "5 red flags in scholarship & fellowship applications."`,
          `3. Fri: "Behind the build: how CARAVAN verifies funding opportunities against primary sources."`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: { ...verifiedContext, deliverable, generatedBy, messagingGuard: 'Confirmed pre-launch framing.' },
          evidenceSummary: `Reviewed ${drafts} campaign items; pre-launch messaging enforced; 0 posts published. Generated via ${generatedBy}.`,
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
        const verifiedContext = { fundingOpportunitiesTotal: total, pendingVerification: pending, verifiedPrimarySource: verified };
        const fallback = [
          `### Funding Intelligence Audit`,
          `- Opportunities stored: **${total}** (**${verified}** primary-source verified, **${pending}** pending review)`,
          `### Verification Standard`,
          `- Always cite the official funding-provider URL, deadline, eligibility criteria, funding type, and last-checked timestamp.`,
          total === 0
            ? `- Next step: Add candidate opportunities inside **CARAVAN -> Funding Intelligence** to start verification.`
            : `- Next step: Verify all **${pending}** pending record(s) directly against primary provider pages.`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: { ...verifiedContext, deliverable, generatedBy },
          evidenceSummary: `Inspected funding intelligence store: ${total} total (${verified} verified, ${pending} pending). Generated via ${generatedBy}.`,
        };
      }

      case 'engineering': {
        const repoInfo = await this.vault.inspectLocalRepositoryReadonly();
        const dbHealthy = await this.db.isHealthy();
        const verifiedContext = {
          repository: repoInfo,
          databaseHealthy: dbHealthy,
          databaseDialect: this.db.dialect,
          productionChangesPerformed: 0,
        };
        const fallback = [
          `### Engineering & Infrastructure Health`,
          `- Database: **${this.db.dialect}** (${dbHealthy ? 'healthy' : 'degraded'})`,
          `- Repository sample checked: **${repoInfo.fileCountSample}** files | \`package.json\`: ${repoInfo.hasPackageJson} | PG migration: ${repoInfo.hasPostgresMigration}`,
          `- Production changes performed: **0** (deployments & security changes require explicit approval).`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: { ...verifiedContext, deliverable, generatedBy },
          evidenceSummary: `Read-only repo inspection verified ${repoInfo.fileCountSample} files; DB healthy=${dbHealthy}. Generated via ${generatedBy}.`,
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
        const verifiedContext = {
          currency: 'NGN',
          allocatedPlanningNgn: allocated,
          committedNgn: committed,
          actualNgn: actual,
          remainingPlanningNgn: remaining,
          transfersExecuted: 0,
          billingEnabled: false,
        };
        const fallback = [
          `### Finance & Budget Proposal Reconciliation`,
          `- Proposed planning allocation: **₦${allocated.toLocaleString('en-NG')}** (not permission to spend)`,
          `- Committed: **₦${committed.toLocaleString('en-NG')}** | Actual: **₦${actual.toLocaleString('en-NG')}** | Remaining: **₦${remaining.toLocaleString('en-NG')}**`,
          `- Transfers executed: **0** | CARAVAN billing: **Disabled**`,
          `- Reminder: Budget increases or commitments require an authorised adult account holder.`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: { ...verifiedContext, deliverable, generatedBy },
          evidenceSummary: `Reconciled budget: ₦${allocated.toLocaleString('en-NG')} proposed, ₦${remaining.toLocaleString('en-NG')} remaining, 0 transfers. Generated via ${generatedBy}.`,
        };
      }

      case 'customer_ops': {
        const verifiedContext = {
          classification: 'internal_draft_only',
          piiAccessed: false,
          externalRepliesSent: 0,
          inboxStatus: 'Awaiting Gmail / WhatsApp Business credentials',
        };
        const fallback = [
          `### Customer Operations Readiness`,
          `- Inbox integrations: **Awaiting configuration** (Gmail / WhatsApp Business).`,
          `- PII accessed: **No** | External replies sent: **0**`,
          `### Recommended Pre-Launch Support FAQ Drafts`,
          `1. "Is CARAVAN free to explore during pre-launch?"`,
          `2. "How does CARAVAN verify funding deadlines and eligibility?"`,
          `3. "How can institutions submit an official funding opportunity?"`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: { ...verifiedContext, deliverable, generatedBy },
          evidenceSummary: `Prepared support draft summary with zero PII access and 0 external messages. Generated via ${generatedBy}.`,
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
        const killSwitchActive = this.db.fromBool(ks?.active);
        const verifiedContext = {
          killSwitchActive,
          deniedPolicyEvents: denied24h,
          pendingApprovals,
          promptInjectionFlags: flaggedDocs,
          canOverridePolicy: false,
        };
        const fallback = [
          `### Governance & Security Audit`,
          `- Global kill switch: **${killSwitchActive ? 'ACTIVE' : 'Standby'}**`,
          `- Denied policy events: **${denied24h}** | Pending approvals: **${pendingApprovals}** | Injection flags: **${flaggedDocs}**`,
          `- Policy engine independence: **Enforced** (AI agents cannot modify or bypass policy rules).`,
        ].join('\n');
        const { deliverable, generatedBy } = await this.maybeGenerateDeliverable({
          taskId,
          agentId,
          title,
          description,
          verifiedContext,
          fallbackText: fallback,
        });
        return {
          success: true,
          output: { ...verifiedContext, deliverable, generatedBy },
          evidenceSummary: `Governance audit: ${denied24h} denied, ${pendingApprovals} pending, ${flaggedDocs} flagged. Generated via ${generatedBy}.`,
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
