-- VANTA v0.7 additive migration: persistent scheduler, run history, and worker heartbeats
-- Non-destructive: CREATE TABLE / INDEX only with default-deny PostgreSQL RLS.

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
  next_run_at TIMESTAMPTZ,
  last_run_at TIMESTAMPTZ,
  run_count INTEGER NOT NULL DEFAULT 0,
  max_runs INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 2,
  retry_backoff_seconds INTEGER NOT NULL DEFAULT 60,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due
  ON scheduled_jobs (status, next_run_at);

CREATE TABLE IF NOT EXISTS scheduled_job_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES scheduled_jobs(id) ON DELETE CASCADE,
  task_id TEXT,
  correlation_id TEXT NOT NULL,
  worker_id TEXT,
  scheduled_for TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('claimed', 'running', 'completed', 'failed', 'skipped_misfire', 'blocked_kill_switch', 'blocked_policy', 'dead_letter')),
  attempt INTEGER NOT NULL DEFAULT 1,
  duration_ms INTEGER,
  error_summary TEXT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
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
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_db_check_at TIMESTAMPTZ,
  last_db_healthy BOOLEAN NOT NULL DEFAULT true,
  metrics_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE scheduled_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE scheduled_job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE worker_heartbeats ENABLE ROW LEVEL SECURITY;
