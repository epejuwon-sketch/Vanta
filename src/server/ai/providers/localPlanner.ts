import type { AIProviderAdapter, AIRequest, AIResponse, ExecutionPlan } from '../providerTypes.js';
import type { AgentId } from '../../../shared/types.js';

function extractNgnAmount(text: string): number {
  const match = text.match(/(?:₦|ngn|naira)\s*([\d,]+(?:\.\d+)?)/i);
  if (!match?.[1]) return 0;
  return Number.parseFloat(match[1].replace(/,/g, '')) || 0;
}

export function buildDeterministicPlan(command: string): ExecutionPlan {
  const lower = command.toLowerCase();
  const amount = extractNgnAmount(command);
  const warnings: string[] = [
    'Planned using Deterministic Local Planner (no external LLM API key configured). Configure Gemini, OpenAI, or Anthropic in Settings for model-backed reasoning.',
  ];

  let primaryAgentId: AgentId = 'growth';
  let primaryActionType = 'report.generate';
  let requiredPermissions = ['report.generate'];
  let steps: ExecutionPlan['steps'] = [];

  if (/\b(transfer|wire|pay|purchase|buy)\b/.test(lower) && amount > 0) {
    primaryAgentId = 'finance';
    primaryActionType = 'finance.transfer';
    requiredPermissions = ['finance.transfer'];
    warnings.push('Financial transfers and purchases are hard-blocked by the independent policy layer.');
    steps = [
      {
        title: `Evaluate policy restriction for ₦${amount.toLocaleString('en-NG')} financial instruction`,
        agentId: 'finance',
        actionType: 'finance.transfer',
        requiredPermissions: ['finance.transfer'],
        description: command,
        estimatedCostNgn: amount,
      },
    ];
  } else if (/\b(budget|spend|expense|cost|ad\s*budget|increase\s+budget)\b/.test(lower)) {
    primaryAgentId = 'finance';
    const isIncrease = /\b(increase|allocate|spend|commit|approve)\b/.test(lower);
    primaryActionType = isIncrease ? 'finance.propose_expense' : 'finance.read';
    requiredPermissions = isIncrease ? ['finance.propose_expense'] : ['finance.read'];
    steps = [
      {
        title: 'Inspect CARAVAN ₦100,000 planning budget and remaining allocations',
        agentId: 'finance',
        actionType: 'finance.read',
        requiredPermissions: ['finance.read'],
        description: 'Verify current allocations, committed amounts, and actual expenditure.',
        estimatedCostNgn: 0,
      },
      {
        title: isIncrease ? 'Submit approval-gated financial request' : 'Generate budget & usage reconciliation summary',
        agentId: 'finance',
        actionType: primaryActionType,
        requiredPermissions,
        description: command,
        estimatedCostNgn: isIncrease ? amount || 1 : 0,
      },
    ];
  } else if (/\b(send\s+(email|message|outreach|whatsapp)|email\s+all|publish\s+now)\b/.test(lower)) {
    primaryAgentId = 'sales';
    primaryActionType = 'external.send_message';
    requiredPermissions = ['external.send_message'];
    warnings.push('External communications require human approval and opt-out verification.');
    steps = [
      {
        title: 'Verify prospect opt-out status and prepare communication draft',
        agentId: 'sales',
        actionType: 'email.draft',
        requiredPermissions: ['email.draft'],
        description: 'Ensure zero opted-out recipients and verify organisation records.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Queue external communication for human approval',
        agentId: 'sales',
        actionType: 'external.send_message',
        requiredPermissions: ['external.send_message'],
        description: command,
        estimatedCostNgn: 0,
      },
    ];
  } else if (/\b(partner|prospect|outreach|institutional|sponsor)\b/.test(lower)) {
    primaryAgentId = 'sales';
    primaryActionType = 'prospect.manage_internal';
    requiredPermissions = ['research.public', 'prospect.manage_internal'];
    steps = [
      {
        title: 'Review existing CARAVAN prospect records and opt-out list',
        agentId: 'sales',
        actionType: 'prospect.manage_internal',
        requiredPermissions: ['prospect.manage_internal'],
        description: 'Check deduplication and existing institutional outreach history.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Prepare structured partner research brief and outreach draft templates',
        agentId: 'research',
        actionType: 'research.public',
        requiredPermissions: ['research.public'],
        description: 'Prioritise verified primary-source organisations relevant to CARAVAN funding categories.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Generate outreach preparation summary (drafts only — no messages sent)',
        agentId: 'sales',
        actionType: 'email.draft',
        requiredPermissions: ['email.draft'],
        description: 'Hold all external outreach behind human approval.',
        estimatedCostNgn: 0,
      },
    ];
  } else if (/\b(grant|loan|scholarship|fellowship|funding|opportunit|research|verify)\b/.test(lower)) {
    primaryAgentId = 'research';
    primaryActionType = 'funding.record_unverified';
    requiredPermissions = ['research.public', 'funding.record_unverified'];
    steps = [
      {
        title: 'Audit current CARAVAN funding catalogue & verification backlog',
        agentId: 'research',
        actionType: 'research.public',
        requiredPermissions: ['research.public'],
        description: 'Inspect recorded opportunities, missing primary-source URLs, and upcoming deadlines.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Compile verification checklist & evidence report',
        agentId: 'research',
        actionType: 'funding.record_unverified',
        requiredPermissions: ['funding.record_unverified'],
        description: command,
        estimatedCostNgn: 0,
      },
    ];
  } else if (/\b(content|social|campaign|copy|calendar|post|marketing)\b/.test(lower)) {
    primaryAgentId = 'marketing';
    primaryActionType = 'campaign.manage_draft';
    requiredPermissions = ['content.prepare', 'campaign.manage_draft'];
    steps = [
      {
        title: 'Review CARAVAN pre-launch messaging rules and content calendar',
        agentId: 'marketing',
        actionType: 'content.prepare',
        requiredPermissions: ['content.prepare'],
        description: 'Confirm messaging accurately represents pre-launch status (no live revenue or billing claims).',
        estimatedCostNgn: 0,
      },
      {
        title: 'Draft campaign brief and content outline (unpublished draft)',
        agentId: 'marketing',
        actionType: 'campaign.manage_draft',
        requiredPermissions: ['campaign.manage_draft'],
        description: command,
        estimatedCostNgn: 0,
      },
    ];
  } else if (/\b(deploy|production|database\s+drop|delete\s+database|migration\s+prod)\b/.test(lower)) {
    primaryAgentId = 'engineering';
    primaryActionType = /\b(delete|drop|wipe|truncate)\b/.test(lower) ? 'db.destructive_op' : 'prod.deploy_high_risk';
    requiredPermissions = [primaryActionType];
    warnings.push('Production deployments and destructive DB operations require authorized adult approval.');
    steps = [
      {
        title: 'Pause execution and route high-risk engineering request to approval queue',
        agentId: 'engineering',
        actionType: primaryActionType,
        requiredPermissions,
        description: command,
        estimatedCostNgn: 0,
      },
    ];
  } else if (/\b(repo|code|bug|test|build|health|api|error|technical|engineering)\b/.test(lower)) {
    primaryAgentId = 'engineering';
    primaryActionType = 'repo.inspect_readonly';
    requiredPermissions = ['repo.inspect_readonly', 'monitor.infrastructure'];
    steps = [
      {
        title: 'Inspect VANTA repository structure and runtime health (read-only)',
        agentId: 'engineering',
        actionType: 'repo.inspect_readonly',
        requiredPermissions: ['repo.inspect_readonly'],
        description: 'Verify key modules, git status, and database/engine health without altering production.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Compile engineering diagnostics summary',
        agentId: 'engineering',
        actionType: 'monitor.infrastructure',
        requiredPermissions: ['monitor.infrastructure'],
        description: command,
        estimatedCostNgn: 0,
      },
    ];
  } else if (/\b(security|audit|permission|governance|risk|kill\s*switch|policy|compliance)\b/.test(lower)) {
    primaryAgentId = 'governance';
    primaryActionType = 'audit.read';
    requiredPermissions = ['audit.read', 'monitor.infrastructure'];
    steps = [
      {
        title: 'Audit recent policy decisions, denied actions, and integration health',
        agentId: 'governance',
        actionType: 'audit.read',
        requiredPermissions: ['audit.read'],
        description: 'Inspect audit log anomalies and verify kill switch & permission isolation.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Produce governance & risk posture briefing',
        agentId: 'governance',
        actionType: 'report.generate',
        requiredPermissions: ['report.generate'],
        description: command,
        estimatedCostNgn: 0,
      },
    ];
  } else if (/\b(support|customer|enquiry|inquiry|feedback|ticket|faq)\b/.test(lower)) {
    primaryAgentId = 'customer_ops';
    primaryActionType = 'support.classify';
    requiredPermissions = ['support.classify', 'email.draft'];
    steps = [
      {
        title: 'Classify enquiry context and check knowledge base entries',
        agentId: 'customer_ops',
        actionType: 'support.classify',
        requiredPermissions: ['support.classify'],
        description: command,
        estimatedCostNgn: 0,
      },
      {
        title: 'Draft response template for owner review',
        agentId: 'customer_ops',
        actionType: 'email.draft',
        requiredPermissions: ['email.draft'],
        description: 'Hold external send behind approval.',
        estimatedCostNgn: 0,
      },
    ];
  } else {
    // Default: Growth Intelligence + Briefing
    primaryAgentId = 'growth';
    primaryActionType = 'report.generate';
    requiredPermissions = ['report.generate', 'research.public'];
    steps = [
      {
        title: 'Gather verified CARAVAN operational state and memory context',
        agentId: 'growth',
        actionType: 'research.public',
        requiredPermissions: ['research.public'],
        description: 'Pull live internal records; explicitly flag unavailable external analytics.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Cross-check pending approvals, budget posture, and security health',
        agentId: 'governance',
        actionType: 'audit.read',
        requiredPermissions: ['audit.read'],
        description: 'Include governance status in operational briefing.',
        estimatedCostNgn: 0,
      },
      {
        title: 'Compile structured CARAVAN briefing and recommended next actions',
        agentId: 'growth',
        actionType: 'report.generate',
        requiredPermissions: ['report.generate'],
        description: command,
        estimatedCostNgn: 0,
      },
    ];
  }

  return {
    objective: command.trim().slice(0, 200),
    summary: `Structured execution plan prepared for CARAVAN (${steps.length} step${steps.length === 1 ? '' : 's'}). Assigned primary lead: ${primaryAgentId}.`,
    classification: 'recommendation',
    primaryAgentId,
    primaryActionType,
    requiredPermissions,
    estimatedCostNgn: amount,
    steps,
    warnings,
  };
}

export class LocalRulePlannerProvider implements AIProviderAdapter {
  public readonly id = 'local_rule_planner' as const;
  public readonly label = 'Deterministic Local Planner (No LLM)';
  public readonly availableModels = ['deterministic-v1'];
  public readonly defaultModel = 'deterministic-v1';

  public isConfigured(): boolean {
    return true;
  }

  public async generate(request: AIRequest): Promise<AIResponse> {
    const start = Date.now();
    const plan = buildDeterministicPlan(request.userPrompt);
    return {
      provider: this.id,
      model: this.defaultModel,
      rawText: JSON.stringify(plan),
      inputTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      latencyMs: Date.now() - start,
    };
  }
}
