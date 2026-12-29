-- VANTA — Production PostgreSQL / Supabase Migration 0001
-- Target: PostgreSQL 15+ (Supabase compatible) with optional pgvector for semantic memory.
-- Status: Ready to apply once DATABASE_URL / Supabase project is provisioned.
-- NOTE: Review Row Level Security (RLS) policies before exposing any table via PostgREST.

create extension if not exists "pgcrypto";
-- Optional: enable when semantic embeddings are configured
-- create extension if not exists "vector";

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  display_name text not null,
  role text not null check (role in ('owner', 'adult_authorizer', 'operator', 'viewer')),
  is_adult_authorizer boolean not null default false,
  failed_login_attempts integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table if not exists sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  user_agent text,
  ip_address text
);
create index if not exists idx_sessions_user on sessions(user_id);

create table if not exists user_settings (
  user_id uuid primary key references users(id) on delete cascade,
  preferred_provider text not null default 'local_rule_planner',
  preferred_model text not null default 'deterministic-v1',
  temperature numeric(3,2) not null default 0.20,
  max_tokens integer not null default 2048,
  global_autonomy_level text not null default 'supervised_autonomous'
    check (global_autonomy_level in ('manual', 'assisted', 'supervised_autonomous')),
  voice_enabled boolean not null default true,
  notifications_enabled boolean not null default true,
  daily_ai_cost_cap_usd numeric(10,4) not null default 5.0000,
  reduce_motion boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists organisations (
  id text primary key,
  name text not null,
  status text not null,
  description text not null,
  created_at timestamptz not null default now()
);

create table if not exists business_workspaces (
  id text primary key,
  organisation_id text not null references organisations(id) on delete cascade,
  name text not null,
  lifecycle_stage text not null check (lifecycle_stage in ('pre_launch', 'beta', 'live', 'paused')),
  billing_enabled boolean not null default false,
  summary text not null,
  target_audiences jsonb not null default '[]'::jsonb,
  funding_categories jsonb not null default '[]'::jsonb,
  objectives jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists agents (
  id text primary key,
  name text not null,
  role_title text not null,
  description text not null,
  status text not null default 'idle' check (status in ('idle', 'active', 'blocked', 'paused')),
  instructions text not null,
  max_concurrent_tasks integer not null default 3,
  daily_cost_limit_ngn numeric(14,2) not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists agent_permissions (
  id uuid primary key default gen_random_uuid(),
  agent_id text not null references agents(id) on delete cascade,
  permission text not null,
  effect text not null check (effect in ('allow', 'require_approval', 'deny')),
  requires_adult_authorizer boolean not null default false,
  unique (agent_id, permission)
);

create table if not exists workflows (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references business_workspaces(id) on delete cascade,
  name text not null,
  mode text not null check (mode in ('observe', 'plan', 'execute', 'optimise', 'escalate')),
  status text not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references business_workspaces(id) on delete cascade,
  workflow_id uuid references workflows(id) on delete set null,
  objective text not null,
  description text not null,
  priority text not null check (priority in ('low', 'medium', 'high', 'critical')),
  mode text not null check (mode in ('observe', 'plan', 'execute', 'optimise', 'escalate')),
  assigned_agent_id text not null references agents(id),
  status text not null check (status in ('queued', 'planning', 'awaiting_approval', 'running', 'completed', 'failed', 'blocked', 'cancelled')),
  required_permissions jsonb not null default '[]'::jsonb,
  dependencies jsonb not null default '[]'::jsonb,
  action_type text not null,
  risk_tier text not null check (risk_tier in ('low', 'medium', 'high', 'critical')),
  idempotency_key text not null unique,
  retry_count integer not null default 0,
  max_retries integer not null default 3,
  next_retry_at timestamptz,
  deadline_at timestamptz,
  estimated_cost_ngn numeric(14,2) not null default 0,
  planner_provider text not null,
  classification text not null,
  verification_status text not null default 'pending' check (verification_status in ('pending', 'verified', 'failed', 'unverified')),
  evidence_summary text,
  final_outcome text,
  error_message text,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_tasks_status on tasks(status);
create index if not exists idx_tasks_agent on tasks(assigned_agent_id);

create table if not exists task_steps (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references tasks(id) on delete cascade,
  step_order integer not null,
  title text not null,
  agent_id text not null references agents(id),
  action_type text not null,
  status text not null,
  risk_tier text not null,
  input_json jsonb not null default '{}'::jsonb,
  output_json jsonb,
  evidence_summary text,
  started_at timestamptz,
  completed_at timestamptz
);
create index if not exists idx_task_steps_task on task_steps(task_id);

create table if not exists agent_messages (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references tasks(id) on delete cascade,
  from_agent_id text not null,
  to_agent_id text not null,
  message_type text not null,
  claim_status text not null check (claim_status in ('verified', 'unverified', 'disputed', 'info')),
  payload_json jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists approvals (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references tasks(id) on delete cascade,
  workspace_id text not null references business_workspaces(id) on delete cascade,
  requested_by_agent_id text not null,
  action_type text not null,
  title text not null,
  summary text not null,
  risk_tier text not null check (risk_tier in ('low', 'medium', 'high', 'critical')),
  requires_adult_authorizer boolean not null default false,
  estimated_cost_ngn numeric(14,2) not null default 0,
  payload_json jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired')),
  decision_reason text,
  decided_by uuid references users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_approvals_status on approvals(status);

create table if not exists integrations (
  id text primary key,
  name text not null,
  category text not null,
  description text not null,
  connection_status text not null default 'disconnected',
  auth_status text not null default 'not_configured',
  capability_status text not null default 'awaiting_configuration',
  health_status text not null default 'unknown',
  supported_actions jsonb not null default '[]'::jsonb,
  unsupported_notes text not null default '',
  granted_permissions jsonb not null default '[]'::jsonb,
  requires_oauth boolean not null default false,
  encrypted_credentials text,
  last_success_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

create table if not exists integration_permissions (
  id uuid primary key default gen_random_uuid(),
  integration_id text not null references integrations(id) on delete cascade,
  agent_id text not null references agents(id) on delete cascade,
  allowed_actions jsonb not null default '[]'::jsonb,
  unique (integration_id, agent_id)
);

create table if not exists execution_logs (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references tasks(id) on delete cascade,
  agent_id text,
  level text not null check (level in ('debug', 'info', 'warn', 'error')),
  event text not null,
  details_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_execution_logs_task on execution_logs(task_id);

create table if not exists audit_events (
  id uuid primary key default gen_random_uuid(),
  actor_id text not null,
  actor_type text not null check (actor_type in ('user', 'agent', 'system', 'policy')),
  action text not null,
  resource_type text not null,
  resource_id text,
  outcome text not null check (outcome in ('allowed', 'denied', 'pending', 'success', 'failure')),
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_events_created on audit_events(created_at desc);

create table if not exists memory_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references business_workspaces(id) on delete cascade,
  category text not null check (category in ('personal', 'business', 'operational', 'knowledge')),
  title text not null,
  content text not null,
  statement_type text not null,
  source text not null,
  confidence numeric(3,2) not null check (confidence between 0 and 1),
  verification_status text not null check (verification_status in ('verified', 'unverified', 'assumption', 'outdated', 'rejected')),
  permissions text not null default 'workspace',
  review_at timestamptz,
  expires_at timestamptz,
  tags jsonb not null default '[]'::jsonb,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
  -- Optional pgvector column:
  -- embedding vector(1536)
);

create table if not exists knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id text not null references business_workspaces(id) on delete cascade,
  title text not null,
  source_url text,
  content text not null,
  untrusted boolean not null default true,
  injection_flagged boolean not null default false,
  verification_status text not null default 'unverified',
  created_at timestamptz not null default now()
);

create table if not exists notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references users(id) on delete cascade,
  severity text not null check (severity in ('info', 'warning', 'critical')),
  title text not null,
  message text not null,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists budgets (
  id text primary key,
  workspace_id text not null references business_workspaces(id) on delete cascade,
  name text not null,
  currency text not null default 'NGN',
  total_proposed_ngn numeric(14,2) not null,
  status text not null default 'proposal_only',
  updated_at timestamptz not null default now()
);

create table if not exists budget_line_items (
  id text primary key,
  budget_id text not null references budgets(id) on delete cascade,
  category text not null,
  label text not null,
  allocated_ngn numeric(14,2) not null check (allocated_ngn >= 0),
  committed_ngn numeric(14,2) not null default 0 check (committed_ngn >= 0),
  actual_ngn numeric(14,2) not null default 0 check (actual_ngn >= 0),
  alert_threshold_pct integer not null default 80 check (alert_threshold_pct between 1 and 100),
  is_reserve boolean not null default false,
  notes text not null default ''
);

create table if not exists expenses (
  id uuid primary key default gen_random_uuid(),
  budget_id text not null references budgets(id) on delete cascade,
  line_item_id text references budget_line_items(id) on delete set null,
  category text not null,
  vendor text not null,
  description text not null,
  amount_ngn numeric(14,2) not null check (amount_ngn > 0),
  status text not null check (status in ('proposed', 'awaiting_approval', 'approved', 'rejected', 'recorded')),
  approval_id uuid references approvals(id) on delete set null,
  recorded_by text not null,
  created_at timestamptz not null default now()
);

create table if not exists usage_records (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  model text not null,
  agent_id text,
  task_id uuid references tasks(id) on delete set null,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  estimated_cost_usd numeric(12,6) not null default 0,
  latency_ms integer not null default 0,
  success boolean not null,
  error_message text,
  created_at timestamptz not null default now()
);

create table if not exists system_health (
  component text primary key,
  status text not null,
  details_json jsonb not null default '{}'::jsonb,
  checked_at timestamptz not null default now()
);

-- Enable Row Level Security (strict default-deny for anon/authenticated PostgREST access)
alter table users enable row level security;
alter table sessions enable row level security;
alter table user_settings enable row level security;
alter table approvals enable row level security;
alter table integrations enable row level security;
alter table audit_events enable row level security;
alter table memory_records enable row level security;
alter table budgets enable row level security;
alter table expenses enable row level security;
-- Server connects via privileged backend role only; add explicit user policies before any direct client Supabase access.
