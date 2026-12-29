-- VANTA — PostgreSQL Migration 0003: Keyring Version Metadata, OAuth States & Integration Health Probes
-- Strictly additive & non-destructive. Default-deny RLS enabled on all new tables.

alter table integrations add column if not exists key_version text;
alter table integrations add column if not exists token_expires_at timestamptz;
alter table integrations add column if not exists last_probe_at timestamptz;
alter table integrations add column if not exists next_probe_at timestamptz;
alter table integrations add column if not exists probe_backoff_failures integer not null default 0;
alter table integrations add column if not exists last_probe_latency_ms integer;

create table if not exists oauth_states (
  state_hash text primary key,
  integration_id text not null references integrations(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  code_verifier text not null,
  redirect_uri text not null,
  requested_scopes jsonb not null default '[]'::jsonb,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_oauth_states_integration on oauth_states(integration_id);
create index if not exists idx_oauth_states_expires on oauth_states(expires_at);

create table if not exists health_probe_history (
  id uuid primary key default gen_random_uuid(),
  integration_id text not null references integrations(id) on delete cascade,
  status text not null check (status in ('healthy', 'degraded', 'unavailable', 'expired', 'rate_limited', 'skipped')),
  http_status integer,
  latency_ms integer not null default 0,
  error_summary text,
  checked_at timestamptz not null default now()
);
create index if not exists idx_health_probe_integration_time on health_probe_history(integration_id, checked_at desc);

alter table oauth_states enable row level security;
alter table health_probe_history enable row level security;
