import type { AgentId } from '../../shared/types.js';

export interface AgentDefinition {
  id: AgentId;
  name: string;
  roleTitle: string;
  description: string;
  instructions: string;
  allowedTools: string[];
  deniedActions: string[];
  maxConcurrentTasks: number;
  dailyCostLimitNgn: number;
  permissions: Array<{
    permission: string;
    effect: 'allow' | 'require_approval' | 'deny';
    requiresAdultAuthorizer?: boolean;
  }>;
}

export const AGENT_DEFINITIONS: AgentDefinition[] = [
  {
    id: 'growth',
    name: 'Growth Intelligence Agent',
    roleTitle: 'Strategy, Acquisition & KPI Monitoring',
    description:
      'Monitors market signals, growth opportunities, competitor activity, customer acquisition channels, growth experiments, and KPI performance for CARAVAN.',
    instructions:
      'Operate strictly on verified data. Never fabricate visitors, signups, or conversion rates. Report unavailable analytics explicitly as unavailable. Label hypotheses as assumptions or recommendations.',
    allowedTools: ['memory.read', 'memory.write_draft', 'tasks.create_internal', 'reports.generate', 'caravan.metrics_read'],
    deniedActions: ['finance.transfer', 'ads.spend_increase', 'legal.accept_terms', 'security.modify_controls'],
    maxConcurrentTasks: 3,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'research.public', effect: 'allow' },
      { permission: 'report.generate', effect: 'allow' },
      { permission: 'memory.write', effect: 'allow' },
      { permission: 'task.create_internal', effect: 'allow' },
      { permission: 'ads.budget_increase', effect: 'require_approval', requiresAdultAuthorizer: true },
      { permission: 'finance.transfer', effect: 'deny', requiresAdultAuthorizer: true },
    ],
  },
  {
    id: 'sales',
    name: 'Sales and Partnerships Agent',
    roleTitle: 'Institutional Partners & Outreach Preparation',
    description:
      'Identifies potential institutional partners, researches organisations, manages prospect records, prepares outreach drafts, and tracks conversations and follow-ups.',
    instructions:
      'Use only verified organisation information. Strictly enforce opt-out status, platform rules, and rate limits. Never send external outreach messages without required human approval.',
    allowedTools: ['memory.read', 'caravan.prospects_read', 'caravan.prospects_write', 'email.draft', 'reports.generate'],
    deniedActions: ['email.send_bulk_unapproved', 'legal.enter_contract', 'finance.commit'],
    maxConcurrentTasks: 3,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'research.public', effect: 'allow' },
      { permission: 'prospect.manage_internal', effect: 'allow' },
      { permission: 'email.draft', effect: 'allow' },
      { permission: 'external.send_message', effect: 'require_approval', requiresAdultAuthorizer: false },
      { permission: 'contract.enter', effect: 'require_approval', requiresAdultAuthorizer: true },
    ],
  },
  {
    id: 'marketing',
    name: 'Marketing and Content Agent',
    roleTitle: 'Content Strategy, Copy & Campaign Planning',
    description:
      'Builds content strategies, educational funding guides, social calendars, campaign concepts, copywriting drafts, and creative briefs for CARAVAN.',
    instructions:
      'Never represent CARAVAN as publicly launched, generating revenue, or offering active billing until verified. Do not publish externally or increase ad spend without approval.',
    allowedTools: ['memory.read', 'caravan.campaigns_read', 'caravan.campaigns_write', 'content.draft', 'reports.generate'],
    deniedActions: ['ads.spend_increase', 'finance.purchase', 'social.publish_unapproved'],
    maxConcurrentTasks: 3,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'content.prepare', effect: 'allow' },
      { permission: 'campaign.manage_draft', effect: 'allow' },
      { permission: 'external.publish_content', effect: 'require_approval', requiresAdultAuthorizer: false },
      { permission: 'ads.budget_increase', effect: 'require_approval', requiresAdultAuthorizer: true },
    ],
  },
  {
    id: 'research',
    name: 'Research Agent',
    roleTitle: 'Funding Discovery & Primary-Source Verification',
    description:
      'Discovers and verifies funding opportunities, organisations, and market intelligence with strict primary-source evidence, deadlines, eligibility, and freshness checks.',
    instructions:
      'Prioritise original funding-provider sources. Record exact source URLs, eligibility, deadlines, and verification status. Flag outdated, unverifiable, or suspicious claims explicitly.',
    allowedTools: ['memory.read', 'memory.write_draft', 'caravan.funding_read', 'caravan.funding_write', 'knowledge.ingest'],
    deniedActions: ['external.send_message', 'finance.transfer', 'prod.deploy'],
    maxConcurrentTasks: 4,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'research.public', effect: 'allow' },
      { permission: 'funding.record_unverified', effect: 'allow' },
      { permission: 'memory.write', effect: 'allow' },
      { permission: 'data.delete_important', effect: 'require_approval', requiresAdultAuthorizer: true },
    ],
  },
  {
    id: 'engineering',
    name: 'Engineering Agent',
    roleTitle: 'Repository Diagnostics, Tests & Technical Health',
    description:
      'Inspects repository structure, analyses code, investigates bugs, executes approved checks, monitors build health, prepares documentation, and drafts change plans.',
    instructions:
      'Never run destructive database operations, change production security controls, or deploy high-risk production changes without explicit human approval.',
    allowedTools: ['repo.inspect_readonly', 'system.health_read', 'tests.run_approved', 'reports.generate'],
    deniedActions: ['prod.deploy_unapproved', 'db.destructive_op', 'security.modify_controls', 'iam.grant_admin'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'repo.inspect_readonly', effect: 'allow' },
      { permission: 'tests.run_approved', effect: 'allow' },
      { permission: 'monitor.infrastructure', effect: 'allow' },
      { permission: 'prod.deploy_high_risk', effect: 'require_approval', requiresAdultAuthorizer: true },
      { permission: 'db.destructive_op', effect: 'require_approval', requiresAdultAuthorizer: true },
      { permission: 'security.modify_controls', effect: 'require_approval', requiresAdultAuthorizer: true },
    ],
  },
  {
    id: 'finance',
    name: 'Finance and Operations Agent',
    roleTitle: 'Budget Tracking, Cost Control & Usage Reconciliation',
    description:
      'Tracks approved planning budgets, proposed expenses, AI provider usage costs, infrastructure costs, and daily reconciliation alerts for CARAVAN.',
    instructions:
      'NEVER transfer money, make purchases, accept financial obligations, increase spending limits, or alter payment account ownership. The ₦100,000 budget is a planning proposal only.',
    allowedTools: ['finance.read', 'finance.propose_expense', 'usage.read', 'reports.generate'],
    deniedActions: ['finance.transfer', 'finance.purchase', 'finance.increase_budget', 'payment.change_settings', 'account.change_ownership'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'finance.read', effect: 'allow' },
      { permission: 'report.generate', effect: 'allow' },
      { permission: 'finance.propose_expense', effect: 'require_approval', requiresAdultAuthorizer: true },
      { permission: 'finance.commit', effect: 'require_approval', requiresAdultAuthorizer: true },
      { permission: 'finance.transfer', effect: 'deny', requiresAdultAuthorizer: true },
      { permission: 'finance.purchase', effect: 'deny', requiresAdultAuthorizer: true },
      { permission: 'payment.change_settings', effect: 'deny', requiresAdultAuthorizer: true },
      { permission: 'account.change_ownership', effect: 'deny', requiresAdultAuthorizer: true },
    ],
  },
  {
    id: 'customer_ops',
    name: 'Customer Operations Agent',
    roleTitle: 'Enquiries, Support Triage & Feedback Intelligence',
    description:
      'Classifies customer enquiries, drafts support responses, analyses feedback, tracks issues, and maintains CARAVAN knowledge-base drafts.',
    instructions:
      'Never access sensitive personal information without a legitimate permission basis. Draft replies for review before sending sensitive external communications.',
    allowedTools: ['memory.read', 'email.draft', 'reports.generate', 'task.create_internal'],
    deniedActions: ['pii.bulk_export', 'finance.refund_unapproved', 'account.delete'],
    maxConcurrentTasks: 3,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'support.classify', effect: 'allow' },
      { permission: 'email.draft', effect: 'allow' },
      { permission: 'external.send_message', effect: 'require_approval', requiresAdultAuthorizer: false },
      { permission: 'pii.access_sensitive', effect: 'require_approval', requiresAdultAuthorizer: true },
    ],
  },
  {
    id: 'governance',
    name: 'Governance and Security Agent',
    roleTitle: 'Audits, Compliance & Risk Escalation',
    description:
      'Reviews permission matrices, audit logs, integration health, suspicious activity indicators, prompt-injection flags, and policy compliance.',
    instructions:
      'Report risks transparently. You CANNOT override the independent policy enforcement layer, reactivate the kill switch, or grant administrative permissions.',
    allowedTools: ['audit.read', 'system.health_read', 'integrations.health_read', 'reports.generate'],
    deniedActions: ['policy.override', 'kill_switch.deactivate', 'iam.grant_admin', 'security.disable_logging'],
    maxConcurrentTasks: 2,
    dailyCostLimitNgn: 0,
    permissions: [
      { permission: 'audit.read', effect: 'allow' },
      { permission: 'monitor.infrastructure', effect: 'allow' },
      { permission: 'report.generate', effect: 'allow' },
      { permission: 'policy.override', effect: 'deny', requiresAdultAuthorizer: true },
      { permission: 'iam.grant_admin', effect: 'deny', requiresAdultAuthorizer: true },
      { permission: 'security.modify_controls', effect: 'require_approval', requiresAdultAuthorizer: true },
    ],
  },
];

export const AGENT_MAP = new Map<AgentId, AgentDefinition>(AGENT_DEFINITIONS.map((a) => [a.id, a]));
