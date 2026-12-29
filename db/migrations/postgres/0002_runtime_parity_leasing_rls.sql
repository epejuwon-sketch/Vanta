-- VANTA — PostgreSQL Migration 0002: Runtime Parity, Durable Task Leasing, Indexes & Full RLS
-- Additive and non-destructive: safely upgrades any DB that applied 0001_initial_schema.sql.
-- Compatible with PostgreSQL 15+ and Supabase (strict default-deny RLS; zero SECURITY DEFINER functions).

-- 1. Align column names with runtime schema safely (no data dropped)
do $$
begin
  if exists (select 1 from information_schema.columns where table_name = 'business_workspaces' and column_name = 'target_audiences') then
    alter table business_workspaces rename column target_audiences to target_audiences_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'business_workspaces' and column_name = 'funding_categories') then
    alter table business_workspaces rename column funding_categories to funding_categories_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'business_workspaces' and column_name = 'objectives') then
    alter table business_workspaces rename column objectives to objectives_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'tasks' and column_name = 'required_permissions') then
    alter table tasks rename column required_permissions to required_permissions_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'tasks' and column_name = 'dependencies') then
    alter table tasks rename column dependencies to dependencies_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'integrations' and column_name = 'supported_actions') then
    alter table integrations rename column supported_actions to supported_actions_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'integrations' and column_name = 'granted_permissions') then
    alter table integrations rename column granted_permissions to granted_permissions_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'integration_permissions' and column_name = 'allowed_actions') then
    alter table integration_permissions rename column allowed_actions to allowed_actions_json;
  end if;
  if exists (select 1 from information_schema.columns where table_name = 'memory_records' and column_name = 'tags') then
    alter table memory_records rename column tags to tags_json;
  end if;
end $$;

-- 2. Add missing columns on existing tables
alter table business_workspaces add column if not exists revenue_model_proposal text not null default '';
alter table business_workspaces add column if not exists launch_readiness_json jsonb not null default '[]'::jsonb;

alter table agents add column if not exists allowed_tools_json jsonb not null default '[]'::jsonb;
alter table agents add column if not exists denied_actions_json jsonb not null default '[]'::jsonb;

-- 3. Durable task leasing, heartbeat, fencing, failure classification & external side-effect state
alter table tasks add column if not exists lease_owner text;
alter table tasks add column if not exists lease_expires_at timestamptz;
alter table tasks add column if not exists lease_token text;
alter table tasks add column if not exists fence_version integer not null default 0;
alter table tasks add column if not exists last_heartbeat_at timestamptz;
alter table tasks add column if not exists failure_class text
  check (failure_class is null or failure_class in ('transient', 'permanent', 'policy', 'kill_switch', 'unknown_external_effect'));
alter table tasks add column if not exists dead_lettered_at timestamptz;
alter table tasks add column if not exists external_effect_state text not null default 'none'
  check (external_effect_state in ('none', 'in_flight', 'unknown', 'confirmed'));

-- 4. Missing core & CARAVAN operational tables
create table if not exists kill_switch_state (
  id integer primary key check (id = 1),
  active boolean not null default false,
  reason text,
  activated_by text,
  activated_at timestamptz,
  reactivated_by text,
  reactivated_at timestamptz
);

create table if not exists prospects (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references business_workspaces(id) on delete cascade,
  organisation text not null,
  contact_name text not null default '',
  contact_email text not null default '',
  category text not null default 'Institutional Partner',
  status text not null default 'identified'
    check (status in ('identified', 'researched', 'draft_ready', 'contacted', 'replied', 'partnered', 'opted_out', 'closed')),
  notes text not null default '',
  source_url text not null default '',
  follow_up_date text,
  last_interaction_at timestamptz,
  opted_out boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists funding_opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references business_workspaces(id) on delete cascade,
  title text not null,
  provider text not null,
  category text not null,
  source_url text not null,
  eligibility text not null,
  applicant_categories_json jsonb not null default '[]'::jsonb,
  deadline text,
  funding_amount text not null default 'Unspecified',
  verification_status text not null default 'pending'
    check (verification_status in ('pending', 'verified', 'outdated', 'rejected')),
  evidence_notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references business_workspaces(id) on delete cascade,
  title text not null,
  channel text not null,
  content_type text not null,
  body_draft text not null default '',
  scheduled_for text,
  status text not null default 'draft',
  metrics_json jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists outbound_idempotency (
  key text primary key,
  channel text not null,
  recipient text not null,
  created_at timestamptz not null default now()
);

-- 5. Uniqueness guards (safe idempotent index creation)
create unique index if not exists uq_task_steps_order on task_steps(task_id, step_order);
create unique index if not exists uq_budget_line_category on budget_line_items(budget_id, category);

-- 6. Foreign key, queue-claiming, lease-recovery & full-text search indexes
create index if not exists idx_tasks_claim_queue on tasks(status, next_retry_at, priority, created_at)
  where status = 'queued';
create index if not exists idx_tasks_expired_lease on tasks(lease_expires_at)
  where status = 'running';
create index if not exists idx_tasks_workspace on tasks(workspace_id);
create index if not exists idx_tasks_workflow on tasks(workflow_id);
create index if not exists idx_tasks_created_desc on tasks(created_at desc);
create index if not exists idx_task_steps_agent on task_steps(agent_id);
create index if not exists idx_agent_messages_task on agent_messages(task_id);
create index if not exists idx_approvals_task on approvals(task_id);
create index if not exists idx_approvals_workspace on approvals(workspace_id);
create index if not exists idx_approvals_decided_by on approvals(decided_by);
create index if not exists idx_business_workspaces_org on business_workspaces(organisation_id);
create index if not exists idx_workflows_workspace on workflows(workspace_id);
create index if not exists idx_expenses_budget on expenses(budget_id);
create index if not exists idx_expenses_line_item on expenses(line_item_id);
create index if not exists idx_expenses_approval on expenses(approval_id);
create index if not exists idx_usage_records_task on usage_records(task_id);
create index if not exists idx_usage_records_created on usage_records(created_at desc);
create index if not exists idx_notifications_user_read on notifications(user_id, read);
create index if not exists idx_memory_workspace_cat on memory_records(workspace_id, category);
create index if not exists idx_knowledge_docs_workspace on knowledge_documents(workspace_id);
create index if not exists idx_prospects_workspace on prospects(workspace_id);
create index if not exists idx_funding_workspace on funding_opportunities(workspace_id);
create index if not exists idx_campaigns_workspace on campaigns(workspace_id);
create index if not exists idx_budgets_workspace on budgets(workspace_id);
create index if not exists idx_integration_perms_agent on integration_permissions(agent_id);

create index if not exists idx_memory_fts_gin on memory_records
  using gin (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, '') || ' ' || coalesce(source, '')));

-- 7. Strict Row Level Security on ALL tables (default-deny for anon/authenticated PostgREST clients)
-- Server connects using a privileged backend role over TLS; never expose service-role keys to browsers.
alter table organisations enable row level security;
alter table business_workspaces enable row level security;
alter table kill_switch_state enable row level security;
alter table agents enable row level security;
alter table agent_permissions enable row level security;
alter table workflows enable row level security;
alter table tasks enable row level security;
alter table task_steps enable row level security;
alter table agent_messages enable row level security;
alter table integration_permissions enable row level security;
alter table execution_logs enable row level security;
alter table knowledge_documents enable row level security;
alter table notifications enable row level security;
alter table budget_line_items enable row level security;
alter table usage_records enable row level security;
alter table system_health enable row level security;
alter table prospects enable row level security;
alter table funding_opportunities enable row level security;
alter table campaigns enable row level security;
alter table outbound_idempotency enable row level security;

-- Explicit owner-scoped policy ONLY on user_settings when Supabase Auth JWT (auth.uid()) is used in future.
-- Note: Never use `TO authenticated USING (true)`.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    drop policy if exists user_settings_self_read on user_settings;
    create policy user_settings_self_read on user_settings
      for select to authenticated
      using (user_id::text = nullif(current_setting('request.jwt.claim.sub', true), ''));

    drop policy if exists notifications_self_read on notifications;
    create policy notifications_self_read on notifications
      for select to authenticated
      using (user_id is not null and user_id::text = nullif(current_setting('request.jwt.claim.sub', true), ''));
  end if;
end $$;
