export type MisfirePolicy = 'skip_to_next' | 'run_once_latest' | 'pause_and_alert';

export interface SchedulerRuntimeConfig {
  schedulerEnabled: boolean;
  workerEnabled: boolean;
  maxConcurrency: number;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  leaseDurationMs: number;
  shutdownTimeoutMs: number;
  maxExecutionMs: number;
  defaultMaxRetries: number;
  defaultMisfirePolicy: MisfirePolicy;
  misfireGraceMs: number;
}

const VALID_MISFIRE_POLICIES = new Set<MisfirePolicy>(['skip_to_next', 'run_once_latest', 'pause_and_alert']);

function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  throw new Error(`Invalid boolean configuration value '${raw}'.`);
}

function parseIntBound(raw: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (!raw?.trim()) return fallback;
  const val = Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(val) || val < min || val > max) {
    throw new Error(`Invalid scheduler config ${name}='${raw}'. Expected integer between ${min} and ${max}.`);
  }
  return val;
}

export function loadSchedulerConfig(env: NodeJS.ProcessEnv = process.env): SchedulerRuntimeConfig {
  const leaseDurationMs = parseIntBound(env.VANTA_TASK_LEASE_MS, 30_000, 1_000, 600_000, 'VANTA_TASK_LEASE_MS');
  const maxHeartbeat = Math.max(250, Math.floor(leaseDurationMs / 2));
  const heartbeatIntervalMs = parseIntBound(
    env.VANTA_TASK_HEARTBEAT_MS,
    Math.min(maxHeartbeat, Math.max(500, Math.floor(leaseDurationMs / 3))),
    250,
    maxHeartbeat,
    'VANTA_TASK_HEARTBEAT_MS',
  );
  const rawMisfire = (env.VANTA_SCHEDULER_MISFIRE_POLICY?.trim() || 'skip_to_next') as MisfirePolicy;
  if (!VALID_MISFIRE_POLICIES.has(rawMisfire)) {
    throw new Error(
      `Invalid VANTA_SCHEDULER_MISFIRE_POLICY='${rawMisfire}'. Expected skip_to_next, run_once_latest, or pause_and_alert.`,
    );
  }

  return {
    schedulerEnabled: parseBool(env.VANTA_SCHEDULER_ENABLED, true),
    workerEnabled: parseBool(env.VANTA_WORKER_ENABLED, true),
    maxConcurrency: parseIntBound(env.VANTA_WORKER_MAX_CONCURRENCY, 2, 1, 16, 'VANTA_WORKER_MAX_CONCURRENCY'),
    pollIntervalMs: parseIntBound(env.VANTA_SCHEDULER_POLL_MS, 5_000, 500, 300_000, 'VANTA_SCHEDULER_POLL_MS'),
    heartbeatIntervalMs,
    leaseDurationMs,
    shutdownTimeoutMs: parseIntBound(env.VANTA_WORKER_SHUTDOWN_TIMEOUT_MS, 10_000, 500, 120_000, 'VANTA_WORKER_SHUTDOWN_TIMEOUT_MS'),
    maxExecutionMs: parseIntBound(env.VANTA_JOB_MAX_EXECUTION_MS, 60_000, 1_000, 600_000, 'VANTA_JOB_MAX_EXECUTION_MS'),
    defaultMaxRetries: parseIntBound(env.VANTA_SCHEDULER_MAX_RETRIES, 2, 0, 10, 'VANTA_SCHEDULER_MAX_RETRIES'),
    defaultMisfirePolicy: rawMisfire,
    misfireGraceMs: parseIntBound(env.VANTA_SCHEDULER_MISFIRE_GRACE_MS, 120_000, 5_000, 3_600_000, 'VANTA_SCHEDULER_MISFIRE_GRACE_MS'),
  };
}
