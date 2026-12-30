import type { DatabaseSync } from 'node:sqlite';

interface Migration {
  id: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    id: '0001_initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner', 'adult_authorizer', 'operator', 'viewer')),
        is_adult_authorizer INTEGER NOT NULL DEFAULT 0,
        failed_login_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TEXT,
        created_at TEXT NOT NULL,
        last_login_at TEXT
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        user_agent TEXT,
        ip_address TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS user_settings (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        preferred_provider TEXT NOT NULL DEFAULT 'local_rule_planner',
        preferred_model TEXT NOT NULL DEFAULT 'deterministic-v1',
        temperature REAL NOT NULL DEFAULT 0.2,
        max_tokens INTEGER NOT NULL DEFAULT 2048,
        global_autonomy_level TEXT NOT NULL DEFAULT 'supervised_autonomous'
          CHECK (global_autonomy_level IN ('manual', 'assisted', 'supervised_autonomous')),
        voice_enabled INTEGER NOT NULL DEFAULT 1,
        notifications_enabled INTEGER NOT NULL DEFAULT 1,
        daily_ai_cost_cap_usd REAL NOT NULL DEFAULT 5.0,
        reduce_motion INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS organisations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        status TEXT NOT NULL,
        description TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS business_workspaces (
        id TEXT PRIMARY KEY,
        organisation_id TEXT NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        lifecycle_stage TEXT NOT NULL CHECK (lifecycle_stage IN ('pre_launch', 'beta', 'live', 'paused')),
        billing_enabled INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL,
        target_audiences_json TEXT NOT NULL DEFAULT '[]',
        funding_categories_json TEXT NOT NULL DEFAULT '[]',
        objectives_json TEXT NOT NULL DEFAULT '[]',
        revenue_model_proposal TEXT NOT NULL DEFAULT '',
        launch_readiness_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kill_switch_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        active INTEGER NOT NULL DEFAULT 0,
        reason TEXT,
        activated_by TEXT,
        activated_at TEXT,
        reactivated_by TEXT,
        reactivated_at TEXT
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        role_title TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'active', 'blocked', 'paused')),
        instructions TEXT NOT NULL,
        allowed_tools_json TEXT NOT NULL DEFAULT '[]',
        denied_actions_json TEXT NOT NULL DEFAULT '[]',
        max_concurrent_tasks INTEGER NOT NULL DEFAULT 3,
        daily_cost_limit_ngn REAL NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_permissions (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        permission TEXT NOT NULL,
        effect TEXT NOT NULL CHECK (effect IN ('allow', 'require_approval', 'deny')),
        requires_adult_authorizer INTEGER NOT NULL DEFAULT 0,
        UNIQUE (agent_id, permission)
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('observe', 'plan', 'execute', 'optimise', 'escalate')),
        status TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
        objective TEXT NOT NULL,
        description TEXT NOT NULL,
        priority TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high', 'critical')),
        mode TEXT NOT NULL CHECK (mode IN ('observe', 'plan', 'execute', 'optimise', 'escalate')),
        assigned_agent_id TEXT NOT NULL REFERENCES agents(id),
        status TEXT NOT NULL CHECK (status IN ('queued', 'planning', 'awaiting_approval', 'running', 'completed', 'failed', 'blocked', 'cancelled')),
        required_permissions_json TEXT NOT NULL DEFAULT '[]',
        dependencies_json TEXT NOT NULL DEFAULT '[]',
        action_type TEXT NOT NULL,
        risk_tier TEXT NOT NULL CHECK (risk_tier IN ('low', 'medium', 'high', 'critical')),
        idempotency_key TEXT NOT NULL UNIQUE,
        retry_count INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        next_retry_at TEXT,
        deadline_at TEXT,
        estimated_cost_ngn REAL NOT NULL DEFAULT 0,
        planner_provider TEXT NOT NULL,
        classification TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'failed', 'unverified')),
        evidence_summary TEXT,
        final_outcome TEXT,
        error_message TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
      CREATE INDEX IF NOT EXISTS idx_tasks_agent ON tasks(assigned_agent_id);
      CREATE INDEX IF NOT EXISTS idx_tasks_created ON tasks(created_at DESC);

      CREATE TABLE IF NOT EXISTS task_steps (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        step_order INTEGER NOT NULL,
        title TEXT NOT NULL,
        agent_id TEXT NOT NULL REFERENCES agents(id),
        action_type TEXT NOT NULL,
        status TEXT NOT NULL,
        risk_tier TEXT NOT NULL,
        input_json TEXT NOT NULL DEFAULT '{}',
        output_json TEXT,
        evidence_summary TEXT,
        started_at TEXT,
        completed_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_task_steps_task ON task_steps(task_id);

      CREATE TABLE IF NOT EXISTS agent_messages (
        id TEXT PRIMARY KEY,
        task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        from_agent_id TEXT NOT NULL,
        to_agent_id TEXT NOT NULL,
        message_type TEXT NOT NULL,
        claim_status TEXT NOT NULL CHECK (claim_status IN ('verified', 'unverified', 'disputed', 'info')),
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        requested_by_agent_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        risk_tier TEXT NOT NULL CHECK (risk_tier IN ('low', 'medium', 'high', 'critical')),
        requires_adult_authorizer INTEGER NOT NULL DEFAULT 0,
        estimated_cost_ngn REAL NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
        decision_reason TEXT,
        decided_by TEXT,
        decided_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);

      CREATE TABLE IF NOT EXISTS integrations (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        description TEXT NOT NULL,
        connection_status TEXT NOT NULL DEFAULT 'disconnected'
          CHECK (connection_status IN ('connected', 'disconnected', 'error')),
        auth_status TEXT NOT NULL DEFAULT 'not_configured'
          CHECK (auth_status IN ('authenticated', 'unauthenticated', 'expired', 'not_configured')),
        capability_status TEXT NOT NULL DEFAULT 'awaiting_configuration',
        health_status TEXT NOT NULL DEFAULT 'unknown'
          CHECK (health_status IN ('healthy', 'degraded', 'unavailable', 'unknown')),
        supported_actions_json TEXT NOT NULL DEFAULT '[]',
        unsupported_notes TEXT NOT NULL DEFAULT '',
        granted_permissions_json TEXT NOT NULL DEFAULT '[]',
        requires_oauth INTEGER NOT NULL DEFAULT 0,
        encrypted_credentials TEXT,
        last_success_at TEXT,
        last_error TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS integration_permissions (
        id TEXT PRIMARY KEY,
        integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
        allowed_actions_json TEXT NOT NULL DEFAULT '[]',
        UNIQUE (integration_id, agent_id)
      );

      CREATE TABLE IF NOT EXISTS execution_logs (
        id TEXT PRIMARY KEY,
        task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        agent_id TEXT,
        level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
        event TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_execution_logs_created ON execution_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system', 'policy')),
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT,
        outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'denied', 'pending', 'success', 'failure')),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_events_created ON audit_events(created_at DESC);

      CREATE TABLE IF NOT EXISTS memory_records (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        category TEXT NOT NULL CHECK (category IN ('personal', 'business', 'operational', 'knowledge')),
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        statement_type TEXT NOT NULL,
        source TEXT NOT NULL,
        confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
        verification_status TEXT NOT NULL CHECK (verification_status IN ('verified', 'unverified', 'assumption', 'outdated', 'rejected')),
        permissions TEXT NOT NULL DEFAULT 'workspace',
        review_at TEXT,
        expires_at TEXT,
        tags_json TEXT NOT NULL DEFAULT '[]',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memory_category ON memory_records(category);

      CREATE TABLE IF NOT EXISTS knowledge_documents (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        source_url TEXT,
        content TEXT NOT NULL,
        untrusted INTEGER NOT NULL DEFAULT 1,
        injection_flagged INTEGER NOT NULL DEFAULT 0,
        verification_status TEXT NOT NULL DEFAULT 'unverified',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        read INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        currency TEXT NOT NULL DEFAULT 'NGN',
        total_proposed_ngn REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'proposal_only',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS budget_line_items (
        id TEXT PRIMARY KEY,
        budget_id TEXT NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        label TEXT NOT NULL,
        allocated_ngn REAL NOT NULL CHECK (allocated_ngn >= 0),
        committed_ngn REAL NOT NULL DEFAULT 0 CHECK (committed_ngn >= 0),
        actual_ngn REAL NOT NULL DEFAULT 0 CHECK (actual_ngn >= 0),
        alert_threshold_pct INTEGER NOT NULL DEFAULT 80 CHECK (alert_threshold_pct BETWEEN 1 AND 100),
        is_reserve INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS expenses (
        id TEXT PRIMARY KEY,
        budget_id TEXT NOT NULL REFERENCES budgets(id) ON DELETE CASCADE,
        line_item_id TEXT REFERENCES budget_line_items(id) ON DELETE SET NULL,
        category TEXT NOT NULL,
        vendor TEXT NOT NULL,
        description TEXT NOT NULL,
        amount_ngn REAL NOT NULL CHECK (amount_ngn > 0),
        status TEXT NOT NULL CHECK (status IN ('proposed', 'awaiting_approval', 'approved', 'rejected', 'recorded')),
        approval_id TEXT REFERENCES approvals(id) ON DELETE SET NULL,
        recorded_by TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        agent_id TEXT,
        task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        success INTEGER NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS system_health (
        component TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        checked_at TEXT NOT NULL
      );

      -- CARAVAN Operational Tables
      CREATE TABLE IF NOT EXISTS prospects (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        organisation TEXT NOT NULL,
        contact_name TEXT NOT NULL DEFAULT '',
        contact_email TEXT NOT NULL DEFAULT '',
        category TEXT NOT NULL DEFAULT 'Institutional Partner',
        status TEXT NOT NULL DEFAULT 'identified',
        notes TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        follow_up_date TEXT,
        last_interaction_at TEXT,
        opted_out INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS funding_opportunities (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        provider TEXT NOT NULL,
        category TEXT NOT NULL,
        source_url TEXT NOT NULL,
        eligibility TEXT NOT NULL,
        applicant_categories_json TEXT NOT NULL DEFAULT '[]',
        deadline TEXT,
        funding_amount TEXT NOT NULL DEFAULT 'Unspecified',
        verification_status TEXT NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'verified', 'outdated', 'rejected')),
        evidence_notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS campaigns (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES business_workspaces(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        channel TEXT NOT NULL,
        content_type TEXT NOT NULL,
        body_draft TEXT NOT NULL DEFAULT '',
        scheduled_for TEXT,
        status TEXT NOT NULL DEFAULT 'draft',
        metrics_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbound_idempotency (
        key TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        recipient TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '0002_memory_fts',
    sql: `
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
        memory_id UNINDEXED,
        title,
        content,
        tags,
        source
      );
    `,
  },
  {
    id: '0003_durable_task_leasing',
    sql: `
      ALTER TABLE tasks ADD COLUMN lease_owner TEXT;
      ALTER TABLE tasks ADD COLUMN lease_expires_at TEXT;
      ALTER TABLE tasks ADD COLUMN lease_token TEXT;
      ALTER TABLE tasks ADD COLUMN fence_version INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN last_heartbeat_at TEXT;
      ALTER TABLE tasks ADD COLUMN failure_class TEXT;
      ALTER TABLE tasks ADD COLUMN dead_lettered_at TEXT;
      ALTER TABLE tasks ADD COLUMN external_effect_state TEXT NOT NULL DEFAULT 'none';
      CREATE INDEX IF NOT EXISTS idx_tasks_expired_lease ON tasks(status, lease_expires_at);
    `,
  },
  {
    id: '0004_v03_keyring_oauth_probes',
    sql: `
      ALTER TABLE integrations ADD COLUMN key_version TEXT;
      ALTER TABLE integrations ADD COLUMN token_expires_at TEXT;
      ALTER TABLE integrations ADD COLUMN last_probe_at TEXT;
      ALTER TABLE integrations ADD COLUMN next_probe_at TEXT;
      ALTER TABLE integrations ADD COLUMN probe_backoff_failures INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE integrations ADD COLUMN last_probe_latency_ms INTEGER;

      CREATE TABLE IF NOT EXISTS oauth_states (
        state_hash TEXT PRIMARY KEY,
        integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_verifier TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        requested_scopes TEXT NOT NULL DEFAULT '[]',
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_states_integration ON oauth_states(integration_id);

      CREATE TABLE IF NOT EXISTS health_probe_history (
        id TEXT PRIMARY KEY,
        integration_id TEXT NOT NULL REFERENCES integrations(id) ON DELETE CASCADE,
        status TEXT NOT NULL CHECK (status IN ('healthy', 'degraded', 'unavailable', 'expired', 'rate_limited', 'skipped')),
        http_status INTEGER,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error_summary TEXT,
        checked_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_health_probe_integration_time ON health_probe_history(integration_id, checked_at DESC);
    `,
  },
  {
    id: '0005_v04_readiness_observability',
    sql: `
      ALTER TABLE integrations ADD COLUMN last_verified_at TEXT;
      ALTER TABLE integrations ADD COLUMN last_failure_category TEXT;
      ALTER TABLE integrations ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE IF NOT EXISTS provider_verifications (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        verification_mode TEXT NOT NULL DEFAULT 'metadata_health_check',
        status TEXT NOT NULL,
        http_status INTEGER,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        failure_category TEXT,
        error_summary TEXT,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        verified_by TEXT NOT NULL,
        checked_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_provider_verifications_provider_time
        ON provider_verifications(provider, checked_at DESC);

      CREATE TABLE IF NOT EXISTS caravan_intelligence_snapshots (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        endpoint_path TEXT NOT NULL,
        source_origin TEXT NOT NULL,
        http_status INTEGER,
        schema_valid INTEGER NOT NULL DEFAULT 0,
        injection_flagged INTEGER NOT NULL DEFAULT 0,
        injection_reasons_json TEXT NOT NULL DEFAULT '[]',
        record_count INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT,
        error_summary TEXT,
        fetched_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_caravan_intel_category_time
        ON caravan_intelligence_snapshots(category, fetched_at DESC);
    `,
  },
  {
    id: '0006_v07_scheduler_worker',
    sql: `
      CREATE TABLE IF NOT EXISTS scheduled_jobs (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'caravan',
        name TEXT NOT NULL,
        command TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('observe', 'plan', 'execute', 'optimise', 'escalate')),
        priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'critical')),
        schedule_type TEXT NOT NULL CHECK (schedule_type IN ('once', 'interval', 'recurring')),
        interval_seconds INTEGER,
        cron_expr TEXT,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        misfire_policy TEXT NOT NULL DEFAULT 'skip_to_next'
          CHECK (misfire_policy IN ('skip_to_next', 'run_once_latest', 'pause_and_alert')),
        status TEXT NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'paused', 'completed', 'cancelled', 'dead_letter')),
        next_run_at TEXT,
        last_run_at TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        max_runs INTEGER,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 2,
        retry_backoff_seconds INTEGER NOT NULL DEFAULT 60,
        idempotency_key TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
        ON scheduled_jobs (status, next_run_at);

      CREATE TABLE IF NOT EXISTS scheduled_job_runs (
        id TEXT PRIMARY KEY,
        job_id TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
        task_id TEXT,
        correlation_id TEXT NOT NULL,
        worker_id TEXT,
        scheduled_for TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('claimed', 'running', 'completed', 'failed', 'skipped_misfire', 'blocked_kill_switch', 'blocked_policy', 'dead_letter')),
        attempt INTEGER NOT NULL DEFAULT 1,
        duration_ms INTEGER,
        error_summary TEXT,
        started_at TEXT,
        finished_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (job_id, scheduled_for)
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_job_time
        ON scheduled_job_runs (job_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_status
        ON scheduled_job_runs (status, created_at DESC);

      CREATE TABLE IF NOT EXISTS worker_heartbeats (
        worker_id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('online', 'draining', 'offline', 'paused')),
        active_jobs INTEGER NOT NULL DEFAULT 0,
        max_concurrency INTEGER NOT NULL DEFAULT 2,
        last_heartbeat_at TEXT NOT NULL,
        last_db_check_at TEXT,
        last_db_healthy INTEGER NOT NULL DEFAULT 1,
        metrics_json TEXT NOT NULL DEFAULT '{}',
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    id: '0007_chat_conversations',
    sql: `
      CREATE TABLE IF NOT EXISTS chat_conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        assistant_id TEXT NOT NULL DEFAULT 'vanta',
        provider_id TEXT,
        model TEXT,
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_conv_updated ON chat_conversations(updated_at DESC);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        assistant_id TEXT,
        provider_id TEXT,
        model TEXT,
        latency_ms INTEGER,
        needs_api_key INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_msg_conv ON chat_messages(conversation_id, created_at ASC);
    `,
  },
  {
    id: '0008_chat_media_grounding',
    sql: `
      ALTER TABLE chat_messages ADD COLUMN attachments_json TEXT;
      ALTER TABLE chat_messages ADD COLUMN sources_json TEXT;
      ALTER TABLE chat_messages ADD COLUMN media_json TEXT;
    `,
  },
  {
    id: '0009_chat_jarvis_tools',
    sql: `
      ALTER TABLE chat_messages ADD COLUMN tool_steps_json TEXT;
    `,
  },
];

export const SQLITE_MIGRATION_IDS = MIGRATIONS.map((m) => m.id);

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT id FROM schema_migrations').all() as Array<{ id: string }>;
  const applied = new Set(appliedRows.map((r) => r.id));

  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) continue;
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
        m.id,
        new Date().toISOString(),
      );
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw new Error(`Migration ${m.id} failed: ${(err as Error).message}`);
    }
  }
}
