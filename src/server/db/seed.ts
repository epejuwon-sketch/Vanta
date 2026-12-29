import type { DatabaseAdapter } from './types.js';
import { nowIso, uid } from './types.js';
import { AGENT_DEFINITIONS } from '../agents/definitions.js';
import { CARAVAN_FUNDING_CATEGORIES, INITIAL_BUDGET_ALLOCATION_NGN } from '../../shared/types.js';

const INTEGRATION_SEEDS = [
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'Communication',
    description: 'Read inbox signals, triage enquiries, and prepare approved email drafts.',
    supportedActions: ['read_metadata', 'draft_email', 'send_approved_email'],
    unsupportedNotes: 'OAuth client credentials and refresh token not configured inside VANTA runtime.',
    requiresOAuth: true,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'whatsapp',
    name: 'WhatsApp Business',
    category: 'Communication',
    description: 'Authorised WhatsApp Business Cloud API messaging and enquiry routing.',
    supportedActions: ['send_template_message', 'receive_webhook', 'track_opt_out'],
    unsupportedNotes: 'Requires Meta WhatsApp Business API phone number ID, verified business account, and permanent token.',
    requiresOAuth: false,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'google_calendar',
    name: 'Google Calendar',
    category: 'Scheduling',
    description: 'Track funding deadlines, partner calls, and operational briefings.',
    supportedActions: ['list_events', 'create_event_approved'],
    unsupportedNotes: 'Requires Google OAuth credentials with least-privilege calendar scope.',
    requiresOAuth: true,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'metricool',
    name: 'Metricool',
    category: 'Marketing',
    description: 'Social media scheduling and channel analytics aggregation.',
    supportedActions: ['list_scheduled_posts', 'fetch_analytics', 'schedule_post_approved'],
    unsupportedNotes: 'Requires Metricool API token and blog/brand ID.',
    requiresOAuth: false,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'meta_ads',
    name: 'Meta Advertising',
    category: 'Advertising',
    description: 'Read campaign performance and monitor ad spend against the ₦25,000 planning cap.',
    supportedActions: ['read_campaigns', 'read_insights', 'pause_campaign_approved'],
    unsupportedNotes: 'Requires Meta Marketing API token and adult-authorised ad account. Budget increases are policy-gated.',
    requiresOAuth: true,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'google_ads',
    name: 'Google Advertising',
    category: 'Advertising',
    description: 'Monitor search campaign metrics against the ₦15,000 planning cap.',
    supportedActions: ['read_campaigns', 'read_metrics'],
    unsupportedNotes: 'Requires Google Ads developer token, OAuth credentials, and adult-authorised billing account.',
    requiresOAuth: true,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'caravan_backend',
    name: 'CARAVAN Backend API',
    category: 'Core Business',
    description: 'Read live CARAVAN platform metrics, registrations, and health status.',
    supportedActions: ['health_check', 'read_analytics', 'sync_funding_records'],
    unsupportedNotes: 'No CARAVAN backend URL or service token is configured. Analytics remain honestly marked Unavailable.',
    requiresOAuth: false,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    category: 'Infrastructure',
    description: 'Monitor DNS, edge routing, Worker health, and security posture.',
    supportedActions: ['read_zones', 'read_workers_status', 'read_analytics'],
    unsupportedNotes: 'Requires scoped read-only Cloudflare API token.',
    requiresOAuth: false,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    category: 'Database',
    description: 'Managed PostgreSQL, pgvector, and RLS-backed cloud persistence target.',
    supportedActions: ['health_check', 'apply_versioned_migrations', 'read_metrics'],
    unsupportedNotes: 'PostgreSQL migrations 0001 & 0002 ready under db/migrations/postgres/. Awaiting Supabase project credentials.',
    requiresOAuth: false,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    category: 'Hosting',
    description: 'Monitor frontend/API deployments, build statuses, and runtime errors.',
    supportedActions: ['list_deployments', 'read_logs', 'check_status'],
    unsupportedNotes: 'Requires scoped Vercel API token and project ID.',
    requiresOAuth: false,
    capabilityStatus: 'awaiting_configuration',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'Engineering',
    description: 'Read-only inspection of the local Vanta repository is operational; remote GitHub API awaits token.',
    supportedActions: ['local_repo_inspect_readonly', 'read_branches', 'list_commits'],
    unsupportedNotes: 'Remote PR/issue API writes are disabled until a fine-grained GitHub token is stored in the encrypted vault.',
    requiresOAuth: false,
    capabilityStatus: 'partially_operational',
  },
  {
    id: 'browser_automation',
    name: 'Isolated Browser Automation',
    category: 'Automation',
    description: 'Sandboxed headless browsing treating all webpage content as untrusted input.',
    supportedActions: ['fetch_readonly_sandboxed'],
    unsupportedNotes: 'No isolated browser worker runtime is attached in this deployment. Marked Planned.',
    requiresOAuth: false,
    capabilityStatus: 'planned',
  },
];

export async function seedDatabase(db: DatabaseAdapter): Promise<void> {
  const ts = nowIso();

  // Kill switch singleton (portable ON CONFLICT DO NOTHING)
  await db.execute(
    `INSERT INTO kill_switch_state (id, active, reason, activated_by, activated_at)
     VALUES (1, ?, NULL, NULL, NULL)
     ON CONFLICT (id) DO NOTHING`,
    [db.toBool(false)],
  );

  // Organisation & CARAVAN Workspace
  await db.execute(
    `INSERT INTO organisations (id, name, status, description, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
    [
      'org-caravan',
      'CARAVAN',
      'pre_launch',
      'Primary business operated by VANTA — funding discovery and access platform in development and pre-launch readiness.',
      ts,
    ],
  );

  const launchReadiness = [
    { item: 'Core platform architecture & VANTA OS control plane', status: 'operational' },
    { item: 'CARAVAN production backend & live analytics connection', status: 'awaiting_configuration' },
    { item: 'Primary-source funding catalogue verification', status: 'partially_operational' },
    { item: 'Institutional partner outreach list & approval flow', status: 'operational' },
    { item: 'Payment processing & billing activation', status: 'unavailable' },
    { item: 'Public launch authorization', status: 'awaiting_approval' },
  ];

  const objectives = [
    { id: 'obj-1', title: 'Validate and verify initial funding opportunities from primary sources', status: 'active' },
    { id: 'obj-2', title: 'Research and prepare outreach drafts for 20 institutional partners', status: 'active' },
    { id: 'obj-3', title: 'Finalise pre-launch content strategy and educational calendar', status: 'active' },
    { id: 'obj-4', title: 'Connect production backend, database, and AI provider keys', status: 'awaiting_configuration' },
  ];

  await db.execute(
    `INSERT INTO business_workspaces (
       id, organisation_id, name, lifecycle_stage, billing_enabled, summary,
       target_audiences_json, funding_categories_json, objectives_json,
       revenue_model_proposal, launch_readiness_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO NOTHING`,
    [
      'caravan',
      'org-caravan',
      'CARAVAN',
      'pre_launch',
      db.toBool(false),
      'CARAVAN is a funding discovery and access platform connecting applicants with opportunities across grants, loans, equity investment, scholarships, fellowships, competitions, procurement, accelerators, research funding, development programmes, and guarantees/subsidies. Currently in development and pre-launch readiness. Billing is disabled.',
      JSON.stringify([
        'Early-stage founders and SMEs',
        'Students and academic researchers',
        'Nonprofits, NGOs, and social enterprises',
        'Creative practitioners and innovators',
        'Institutional partners and funding providers',
      ]),
      JSON.stringify(CARAVAN_FUNDING_CATEGORIES),
      JSON.stringify(objectives),
      'Pre-launch proposal (not active): freemium funding discovery with potential institutional partnerships and premium workspace tools. No active payment processing or revenue.',
      JSON.stringify(launchReadiness),
      ts,
    ],
  );

  // 8 Specialist Agents + Permissions
  for (const agent of AGENT_DEFINITIONS) {
    await db.execute(
      `INSERT INTO agents (
         id, name, role_title, description, status, instructions,
         allowed_tools_json, denied_actions_json, max_concurrent_tasks,
         daily_cost_limit_ngn, updated_at
       ) VALUES (?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         role_title = EXCLUDED.role_title,
         description = EXCLUDED.description,
         instructions = EXCLUDED.instructions,
         allowed_tools_json = EXCLUDED.allowed_tools_json,
         denied_actions_json = EXCLUDED.denied_actions_json,
         max_concurrent_tasks = EXCLUDED.max_concurrent_tasks,
         updated_at = EXCLUDED.updated_at`,
      [
        agent.id,
        agent.name,
        agent.roleTitle,
        agent.description,
        agent.instructions,
        JSON.stringify(agent.allowedTools),
        JSON.stringify(agent.deniedActions),
        agent.maxConcurrentTasks,
        agent.dailyCostLimitNgn,
        ts,
      ],
    );

    for (const perm of agent.permissions) {
      if (db.dialect === 'postgres') {
        await db.execute(
          `INSERT INTO agent_permissions (agent_id, permission, effect, requires_adult_authorizer)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (agent_id, permission) DO NOTHING`,
          [agent.id, perm.permission, perm.effect, db.toBool(Boolean(perm.requiresAdultAuthorizer))],
        );
      } else {
        await db.execute(
          `INSERT INTO agent_permissions (id, agent_id, permission, effect, requires_adult_authorizer)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (agent_id, permission) DO NOTHING`,
          [
            `${agent.id}:${perm.permission}`,
            agent.id,
            perm.permission,
            perm.effect,
            db.toBool(Boolean(perm.requiresAdultAuthorizer)),
          ],
        );
      }
    }
  }

  // 12 Integrations
  for (const intg of INTEGRATION_SEEDS) {
    const isLocalGit = intg.id === 'github';
    await db.execute(
      `INSERT INTO integrations (
         id, name, category, description, connection_status, auth_status,
         capability_status, health_status, supported_actions_json, unsupported_notes,
         granted_permissions_json, requires_oauth, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)
       ON CONFLICT (id) DO NOTHING`,
      [
        intg.id,
        intg.name,
        intg.category,
        intg.description,
        isLocalGit ? 'connected' : 'disconnected',
        'not_configured',
        intg.capabilityStatus,
        isLocalGit ? 'healthy' : 'unavailable',
        JSON.stringify(intg.supportedActions),
        intg.unsupportedNotes,
        db.toBool(intg.requiresOAuth),
        ts,
      ],
    );
  }

  // Initial ₦100,000 CARAVAN marketing budget proposal
  await db.execute(
    `INSERT INTO budgets (id, workspace_id, name, currency, total_proposed_ngn, status, updated_at)
     VALUES (?, ?, ?, 'NGN', 100000, 'proposal_only', ?)
     ON CONFLICT (id) DO NOTHING`,
    ['budget-caravan-launch', 'caravan', 'CARAVAN Pre-Launch Marketing Budget Proposal', ts],
  );

  for (const item of INITIAL_BUDGET_ALLOCATION_NGN) {
    await db.execute(
      `INSERT INTO budget_line_items (
         id, budget_id, category, label, allocated_ngn, committed_ngn, actual_ngn,
         alert_threshold_pct, is_reserve, notes
       ) VALUES (?, ?, ?, ?, ?, 0, 0, 80, ?, ?)
       ON CONFLICT (id) DO NOTHING`,
      [
        `line-${item.category}`,
        'budget-caravan-launch',
        item.category,
        item.label,
        item.allocatedNgn,
        db.toBool(item.isReserve),
        'Proposed planning limit only — not authorization to spend.',
      ],
    );
  }

  // Seed strictly factual baseline CARAVAN memory records (once)
  const memCount = await db.queryOne<{ cnt: number | string }>('SELECT COUNT(*) AS cnt FROM memory_records');
  if (db.toNum(memCount?.cnt) === 0) {
    const baselineMemories = [
      {
        category: 'business',
        title: 'CARAVAN Current Lifecycle Stage',
        content:
          'CARAVAN is currently in development and pre-launch readiness. It must NEVER be represented as publicly launched, generating revenue, or fully operational until verified evidence establishes that status. Billing is disabled.',
        statementType: 'fact',
        source: 'Owner Directive — Master Build Specification',
        confidence: 1.0,
        verificationStatus: 'verified',
        tags: ['caravan', 'status', 'pre-launch', 'billing'],
      },
      {
        category: 'business',
        title: 'CARAVAN Core Funding Categories',
        content: `CARAVAN connects applicants with funding opportunities across 11 categories: ${CARAVAN_FUNDING_CATEGORIES.join(', ')}.`,
        statementType: 'fact',
        source: 'Owner Directive — Master Build Specification',
        confidence: 1.0,
        verificationStatus: 'verified',
        tags: ['caravan', 'funding', 'categories'],
      },
      {
        category: 'business',
        title: '₦100,000 Marketing Budget Planning Proposal',
        content:
          'Initial planning allocation proposal (NOT permission to spend): Meta ads ₦25,000; Google ads ₦15,000; Content & creative ₦15,000; Partnership outreach ₦20,000; Conversion optimisation ₦10,000; Reserve ₦15,000. VANTA must never increase limits or commit funds independently.',
        statementType: 'fact',
        source: 'Owner Directive — Financial Governance',
        confidence: 1.0,
        verificationStatus: 'verified',
        tags: ['budget', 'ngn', 'governance', 'marketing'],
      },
      {
        category: 'operational',
        title: 'Adult Authorization Policy Constraint',
        content:
          'Because the system may be operated by a minor, all legal, payment, financial-account, advertising spend increase, and contractual actions are strictly restricted to an authorized adult account holder (is_adult_authorizer = true).',
        statementType: 'user_instruction',
        source: 'Independent Policy Engine Rule',
        confidence: 1.0,
        verificationStatus: 'verified',
        tags: ['policy', 'security', 'governance', 'adult-authorizer'],
      },
    ];

    for (const m of baselineMemories) {
      const id = uid();
      await db.execute(
        `INSERT INTO memory_records (
           id, workspace_id, category, title, content, statement_type, source,
           confidence, verification_status, permissions, review_at, expires_at,
           tags_json, created_by, created_at, updated_at
         ) VALUES (?, 'caravan', ?, ?, ?, ?, ?, ?, ?, 'agents_read', NULL, NULL, ?, 'system', ?, ?)`,
        [
          id,
          m.category,
          m.title,
          m.content,
          m.statementType,
          m.source,
          m.confidence,
          m.verificationStatus,
          JSON.stringify(m.tags),
          ts,
          ts,
        ],
      );
      if (db.dialect === 'sqlite') {
        await db.execute(
          'INSERT INTO memory_fts (memory_id, title, content, tags, source) VALUES (?, ?, ?, ?, ?)',
          [id, m.title, m.content, m.tags.join(' '), m.source],
        );
      }
    }
  }
}
