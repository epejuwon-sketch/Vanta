-- VANTA v0.4 additive migration: provider readiness, observability fields, and CARAVAN read-only provenance
-- Non-destructive: only ADDs columns and CREATEs new RLS-protected tables.

ALTER TABLE integrations ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ;
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS last_failure_category TEXT;
ALTER TABLE integrations ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT false;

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
  estimated_cost_usd NUMERIC(12, 8) NOT NULL DEFAULT 0,
  verified_by TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_provider_verifications_provider_time
  ON provider_verifications (provider, checked_at DESC);

CREATE TABLE IF NOT EXISTS caravan_intelligence_snapshots (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  endpoint_path TEXT NOT NULL,
  source_origin TEXT NOT NULL,
  http_status INTEGER,
  schema_valid BOOLEAN NOT NULL DEFAULT false,
  injection_flagged BOOLEAN NOT NULL DEFAULT false,
  injection_reasons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  record_count INTEGER NOT NULL DEFAULT 0,
  payload_json JSONB,
  error_summary TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_caravan_intel_category_time
  ON caravan_intelligence_snapshots (category, fetched_at DESC);

-- Default-deny RLS for all new tables (matches Supabase/PostgreSQL security posture)
ALTER TABLE provider_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE caravan_intelligence_snapshots ENABLE ROW LEVEL SECURITY;
