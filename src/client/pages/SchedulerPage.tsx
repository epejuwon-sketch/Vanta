import React, { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  ShieldAlert,
  Plus,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { StatusBadge } from '../components/StatusBadge';

interface ScheduledJob {
  id: string;
  workspaceId: string;
  name: string;
  command: string;
  mode: string;
  priority: string;
  scheduleType: 'once' | 'interval' | 'recurring';
  intervalSeconds: number | null;
  cronExpr: string | null;
  timezone: string;
  misfirePolicy: string;
  status: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  runCount: number;
  maxRuns: number | null;
  consecutiveFailures: number;
  maxRetries: number;
  retryBackoffSeconds: number;
  createdAt: string;
}

interface ScheduledRun {
  id: string;
  jobId: string;
  taskId: string | null;
  correlationId: string;
  workerId: string | null;
  scheduledFor: string;
  status: string;
  attempt: number;
  durationMs: number | null;
  errorSummary: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

interface WorkerHeartbeat {
  workerId: string;
  status: string;
  activeJobs: number;
  maxConcurrency: number;
  lastHeartbeatAt: string;
  lastDbCheckAt: string | null;
  lastDbHealthy: boolean;
  startedAt: string;
}

interface SchedulerOverview {
  scheduler: {
    enabled: boolean;
    running: boolean;
    draining: boolean;
    pollIntervalMs: number;
    defaultMisfirePolicy: string;
    misfireGraceMs: number;
    defaultMaxRetries: number;
    maxExecutionMs: number;
  };
  worker: {
    workerId: string;
    enabled: boolean;
    running: boolean;
    draining: boolean;
    activeJobs: number;
    maxConcurrency: number;
    leaseDurationMs: number;
    heartbeatIntervalMs: number;
    shutdownTimeoutMs: number;
    lastDbStatus: { healthy: boolean; checkedAt: string | null };
  };
  database: {
    dialect: string;
    healthy: boolean;
  };
  killSwitch: {
    active: boolean;
    reason?: string | null;
  };
  jobCounts: Record<string, number>;
  taskCounts: Record<string, number>;
  metrics: Record<string, number>;
  workers: WorkerHeartbeat[];
  jobs: ScheduledJob[];
  recentRuns: ScheduledRun[];
  hostedContinuousOperation: boolean;
  statusNote: string;
}

function fmtTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export const SchedulerPage: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [data, setData] = useState<SchedulerOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Create form state
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [mode, setMode] = useState<'observe' | 'plan' | 'execute' | 'optimise' | 'escalate'>('plan');
  const [priority, setPriority] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [scheduleType, setScheduleType] = useState<'once' | 'interval' | 'recurring'>('interval');
  const [intervalSeconds, setIntervalSeconds] = useState(3600);
  const [cronExpr, setCronExpr] = useState('0 9 * * *');
  const [runAt, setRunAt] = useState('');
  const [timezone, setTimezone] = useState('UTC');
  const [misfirePolicy, setMisfirePolicy] = useState<'skip_to_next' | 'run_once_latest' | 'pause_and_alert'>('skip_to_next');
  const [maxRuns, setMaxRuns] = useState<string>('');

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<SchedulerOverview>('/api/v1/scheduler/overview');
      setData(res);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 10_000);
    return () => clearInterval(t);
  }, [load]);

  const runAction = async (key: string, fn: () => Promise<string>) => {
    setBusyId(key);
    setError(null);
    setActionMsg(null);
    try {
      const msg = await fn();
      setActionMsg(msg);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    await runAction('create', async () => {
      const payload: Record<string, unknown> = {
        name,
        command,
        mode,
        priority,
        scheduleType,
        timezone,
        misfirePolicy,
      };
      if (scheduleType === 'interval') payload.intervalSeconds = Number(intervalSeconds);
      if (scheduleType === 'recurring') payload.cronExpr = cronExpr;
      if (scheduleType === 'once') payload.runAt = new Date(runAt).toISOString();
      if (maxRuns.trim()) payload.maxRuns = Number(maxRuns);

      const res = await apiRequest<{ job: ScheduledJob; duplicate: boolean }>('/api/v1/scheduler/jobs', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setName('');
      setCommand('');
      setShowCreate(false);
      return res.duplicate
        ? `Duplicate schedule suppressed — existing job "${res.job.name}" retained.`
        : `Schedule "${res.job.name}" created.`;
    });
  };

  const schedulerBadge = !data
    ? 'unknown'
    : data.killSwitch.active
      ? 'paused'
      : !data.scheduler.enabled
        ? 'unavailable'
        : data.scheduler.draining
          ? 'draining'
          : data.scheduler.running
            ? 'online'
            : 'offline';

  const workerBadge = !data
    ? 'unknown'
    : data.killSwitch.active
      ? 'paused'
      : !data.worker.enabled
        ? 'unavailable'
        : data.worker.draining
          ? 'draining'
          : !data.database.healthy
            ? 'failed'
            : data.worker.running
              ? 'online'
              : 'offline';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-slate-900 flex items-center gap-2">
            <CalendarClock className="h-5 w-5 text-sky-600" />
            Scheduler &amp; Autonomous Worker
          </h1>
          <p className="text-xs text-slate-600 mt-1">
            Durable job schedules, lease-protected execution, misfire safety, and dead-letter recovery.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/80 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-white transition-colors"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          {canManage && (
            <>
              <button
                type="button"
                disabled={busyId === 'tick' || data?.killSwitch.active}
                onClick={() =>
                  void runAction('tick', async () => {
                    const res = await apiRequest<{ result: { scheduledDispatched: number; tasksProcessed: number } }>(
                      '/api/v1/scheduler/tick',
                      { method: 'POST' },
                    );
                    return `Tick completed: ${res.result.scheduledDispatched} scheduled dispatched, ${res.result.tasksProcessed} task(s) claimed.`;
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50/90 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50 transition-colors"
              >
                <Play className="h-3.5 w-3.5" /> Run Safe Tick
              </button>
              <button
                type="button"
                disabled={data?.killSwitch.active}
                onClick={() => setShowCreate((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50 transition-colors"
              >
                <Plus className="h-3.5 w-3.5" /> New Schedule
              </button>
            </>
          )}
        </div>
      </div>

      {/* Honest runtime disclaimer */}
      <div className="glass-panel rounded-2xl p-4 border-amber-200/70 bg-amber-50/50 flex items-start gap-3">
        <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
        <div className="text-xs text-amber-900 space-y-1">
          <p className="font-semibold">Local Runtime — Not Hosted 24/7 Operation</p>
          <p className="text-amber-800/90">
            {data?.statusNote ??
              'Schedules persist in the database, but continuous 24/7 execution requires an authorised, deployed, and monitored hosted worker.'}
          </p>
        </div>
      </div>

      {data?.killSwitch.active && (
        <div className="glass-panel rounded-2xl p-4 border-rose-200/80 bg-rose-50/70 flex items-start gap-3">
          <ShieldAlert className="h-4 w-4 text-rose-700 shrink-0 mt-0.5" />
          <div className="text-xs text-rose-900">
            <p className="font-semibold">Global Kill Switch Active — Execution Paused</p>
            <p className="text-rose-800/90 mt-0.5">
              {data.killSwitch.reason || 'All scheduled dispatches, resumes, and dead-letter requeues are blocked.'}
            </p>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          {error}
        </div>
      )}
      {actionMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" /> {actionMsg}
        </div>
      )}

      {loading && !data ? (
        <div className="glass-panel rounded-2xl p-8 text-center text-xs text-slate-500">Loading scheduler runtime…</div>
      ) : data ? (
        <>
          {/* Status Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="glass-panel rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Scheduler</span>
                <StatusBadge status={schedulerBadge} />
              </div>
              <p className="text-sm font-semibold text-slate-900">
                {data.scheduler.enabled ? `Poll every ${Math.round(data.scheduler.pollIntervalMs / 1000)}s` : 'Disabled'}
              </p>
              <p className="text-[11px] text-slate-500">
                Misfire: <span className="font-mono-tech">{data.scheduler.defaultMisfirePolicy}</span>
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Worker</span>
                <StatusBadge status={workerBadge} />
              </div>
              <p className="text-sm font-semibold text-slate-900">
                {data.worker.activeJobs} / {data.worker.maxConcurrency} active jobs
              </p>
              <p className="text-[11px] text-slate-500 font-mono-tech truncate" title={data.worker.workerId}>
                {data.worker.workerId}
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 flex items-center gap-1">
                  <Database className="h-3 w-3" /> Database
                </span>
                <StatusBadge status={data.database.healthy ? 'healthy' : 'failed'} />
              </div>
              <p className="text-sm font-semibold text-slate-900 capitalize">{data.database.dialect}</p>
              <p className="text-[11px] text-slate-500">
                Last check: {fmtTime(data.worker.lastDbStatus.checkedAt)}
              </p>
            </div>

            <div className="glass-panel rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500">Queues</span>
                <StatusBadge status={(data.jobCounts.dead_letter ?? 0) > 0 ? 'failed' : 'idle'} label={`${data.jobCounts.dead_letter ?? 0} dead letter`} />
              </div>
              <p className="text-sm font-semibold text-slate-900">
                {data.jobCounts.active ?? 0} active · {data.jobCounts.paused ?? 0} paused
              </p>
              <p className="text-[11px] text-slate-500">
                Tasks queued: {data.taskCounts.queued ?? 0} · running: {data.taskCounts.running ?? 0}
              </p>
            </div>
          </div>

          {/* Create Schedule Drawer */}
          {showCreate && canManage && (
            <form onSubmit={(e) => void handleCreate(e)} className="glass-panel rounded-2xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900">Create Persistent Schedule</h2>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="text-xs text-slate-500 hover:text-slate-800"
                >
                  Close
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Every scheduled run routes through the Autonomy Engine, Policy Engine, and Kill Switch — it never grants elevated or adult-authorizer permissions.
              </p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-700">Schedule Name</span>
                  <input
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Daily CARAVAN Readiness Brief"
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-700">Schedule Type</span>
                  <select
                    value={scheduleType}
                    onChange={(e) => setScheduleType(e.target.value as 'once' | 'interval' | 'recurring')}
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="interval">Interval (seconds)</option>
                    <option value="recurring">Recurring (cron)</option>
                    <option value="once">One-time</option>
                  </select>
                </label>
                <label className="block space-y-1 md:col-span-2">
                  <span className="text-[11px] font-medium text-slate-700">Command / Objective</span>
                  <input
                    required
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    placeholder="Prepare CARAVAN operational readiness briefing using verified memory"
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  />
                </label>
                {scheduleType === 'interval' && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Interval (seconds, min 10)</span>
                    <input
                      type="number"
                      min={10}
                      max={604800}
                      required
                      value={intervalSeconds}
                      onChange={(e) => setIntervalSeconds(Number(e.target.value))}
                      className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                    />
                  </label>
                )}
                {scheduleType === 'recurring' && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Cron (`min hour|* * * dow|*`)</span>
                    <input
                      required
                      value={cronExpr}
                      onChange={(e) => setCronExpr(e.target.value)}
                      placeholder="0 9 * * *"
                      className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs font-mono-tech text-slate-900"
                    />
                  </label>
                )}
                {scheduleType === 'once' && (
                  <label className="block space-y-1">
                    <span className="text-[11px] font-medium text-slate-700">Run At (local time)</span>
                    <input
                      type="datetime-local"
                      required
                      value={runAt}
                      onChange={(e) => setRunAt(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                    />
                  </label>
                )}
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-700">IANA Timezone</span>
                  <input
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    placeholder="Africa/Lagos"
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-700">Autonomy Mode</span>
                  <select
                    value={mode}
                    onChange={(e) => setMode(e.target.value as typeof mode)}
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="observe">Observe</option>
                    <option value="plan">Plan</option>
                    <option value="execute">Execute (policy-gated)</option>
                    <option value="optimise">Optimise</option>
                    <option value="escalate">Escalate</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-700">Misfire Policy</span>
                  <select
                    value={misfirePolicy}
                    onChange={(e) => setMisfirePolicy(e.target.value as typeof misfirePolicy)}
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="skip_to_next">Skip to next window (safe default)</option>
                    <option value="run_once_latest">Run once for latest window</option>
                    <option value="pause_and_alert">Pause and alert operator</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-700">Priority</span>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as typeof priority)}
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="critical">Critical</option>
                  </select>
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-slate-700">Max Runs (optional)</span>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    value={maxRuns}
                    onChange={(e) => setMaxRuns(e.target.value)}
                    placeholder="Unlimited"
                    className="w-full rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs text-slate-900"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="submit"
                  disabled={busyId === 'create'}
                  className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-50"
                >
                  {busyId === 'create' ? 'Saving…' : 'Create Schedule'}
                </button>
              </div>
            </form>
          )}

          {/* Runtime Metrics Strip */}
          <div className="glass-panel rounded-2xl p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-3">
              Runtime Metrics (Current Process)
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-center">
              {[
                ['Scheduled', data.metrics.jobsScheduled ?? 0],
                ['Claimed', data.metrics.jobsClaimed ?? 0],
                ['Completed', data.metrics.jobsCompleted ?? 0],
                ['Failed / Crashes', (data.metrics.jobsFailed ?? 0) + (data.metrics.workerCrashes ?? 0)],
                ['Policy Denials', data.metrics.policyDenials ?? 0],
                ['Retried', data.metrics.jobsRetried ?? 0],
                ['Escalated', data.metrics.jobsEscalated ?? 0],
                ['Misfires', data.metrics.schedulerMisfires ?? 0],
                ['Lease Recoveries', data.metrics.leaseRecoveries ?? 0],
                ['Max Exec (s)', Math.round(data.scheduler.maxExecutionMs / 1000)],
              ].map(([label, val]) => (
                <div key={String(label)} className="rounded-xl bg-white/60 border border-slate-200/60 px-2 py-2.5">
                  <p className="text-base font-semibold text-slate-900 font-mono-tech">{val}</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">{label}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Active Workers */}
          <div className="glass-panel rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Cpu className="h-4 w-4 text-sky-600" /> Worker Heartbeats
            </h2>
            {data.workers.length === 0 ? (
              <p className="text-xs text-slate-500">No worker heartbeats recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-[11px] text-slate-500 border-b border-slate-200/70">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Worker ID</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 pr-3 font-medium">Concurrency</th>
                      <th className="py-2 pr-3 font-medium">DB Check</th>
                      <th className="py-2 font-medium">Last Heartbeat</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.workers.map((w) => (
                      <tr key={w.workerId}>
                        <td className="py-2 pr-3 font-mono-tech text-slate-800">{w.workerId}</td>
                        <td className="py-2 pr-3">
                          <StatusBadge status={w.status} />
                        </td>
                        <td className="py-2 pr-3 text-slate-700">
                          {w.activeJobs} / {w.maxConcurrency}
                        </td>
                        <td className="py-2 pr-3">
                          <StatusBadge status={w.lastDbHealthy ? 'healthy' : 'failed'} />
                        </td>
                        <td className="py-2 text-slate-500">{fmtTime(w.lastHeartbeatAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Scheduled Jobs */}
          <div className="glass-panel rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Scheduled Jobs ({data.jobs.length})</h2>
            {data.jobs.length === 0 ? (
              <p className="text-xs text-slate-500">No scheduled jobs configured yet.</p>
            ) : (
              <div className="space-y-2.5">
                {data.jobs.map((job) => (
                  <div
                    key={job.id}
                    className="rounded-xl border border-slate-200/70 bg-white/70 p-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-900">{job.name}</span>
                        <StatusBadge status={job.status} />
                        <span className="text-[10px] font-mono-tech rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">
                          {job.scheduleType === 'interval'
                            ? `every ${job.intervalSeconds}s`
                            : job.scheduleType === 'recurring'
                              ? `${job.cronExpr} (${job.timezone})`
                              : `once (${job.timezone})`}
                        </span>
                        <span className="text-[10px] text-slate-500">
                          {job.mode} · {job.misfirePolicy}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 truncate">{job.command}</p>
                      <p className="text-[10px] text-slate-500">
                        Next: {fmtTime(job.nextRunAt)} · Last: {fmtTime(job.lastRunAt)} · Runs: {job.runCount}
                        {job.maxRuns ? `/${job.maxRuns}` : ''} · Failures: {job.consecutiveFailures}/{job.maxRetries}
                      </p>
                    </div>
                    {canManage && (
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {job.status === 'active' && (
                          <button
                            type="button"
                            disabled={busyId === `pause:${job.id}`}
                            onClick={() =>
                              void runAction(`pause:${job.id}`, async () => {
                                await apiRequest(`/api/v1/scheduler/jobs/${job.id}/pause`, { method: 'POST' });
                                return `Paused "${job.name}".`;
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                          >
                            <Pause className="h-3 w-3" /> Pause
                          </button>
                        )}
                        {job.status === 'paused' && (
                          <button
                            type="button"
                            disabled={busyId === `resume:${job.id}` || data.killSwitch.active}
                            onClick={() =>
                              void runAction(`resume:${job.id}`, async () => {
                                await apiRequest(`/api/v1/scheduler/jobs/${job.id}/resume`, { method: 'POST' });
                                return `Resumed "${job.name}".`;
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                          >
                            <Play className="h-3 w-3" /> Resume
                          </button>
                        )}
                        {job.status === 'dead_letter' && (
                          <button
                            type="button"
                            disabled={busyId === `requeue:${job.id}` || data.killSwitch.active}
                            onClick={() =>
                              void runAction(`requeue:${job.id}`, async () => {
                                await apiRequest(`/api/v1/scheduler/jobs/${job.id}/requeue`, { method: 'POST' });
                                return `Requeued dead-letter job "${job.name}".`;
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" /> Requeue
                          </button>
                        )}
                        {job.status !== 'cancelled' && job.status !== 'completed' && (
                          <button
                            type="button"
                            disabled={busyId === `cancel:${job.id}`}
                            onClick={() =>
                              void runAction(`cancel:${job.id}`, async () => {
                                await apiRequest(`/api/v1/scheduler/jobs/${job.id}/cancel`, { method: 'POST' });
                                return `Cancelled "${job.name}".`;
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                          >
                            <Square className="h-3 w-3" /> Cancel
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Execution & Dead-Letter History */}
          <div className="glass-panel rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">Execution &amp; Dead-Letter History</h2>
            {data.recentRuns.length === 0 ? (
              <p className="text-xs text-slate-500">No scheduled executions recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="text-[11px] text-slate-500 border-b border-slate-200/70">
                    <tr>
                      <th className="py-2 pr-3 font-medium">Scheduled For</th>
                      <th className="py-2 pr-3 font-medium">Status</th>
                      <th className="py-2 pr-3 font-medium">Attempt</th>
                      <th className="py-2 pr-3 font-medium">Duration</th>
                      <th className="py-2 pr-3 font-medium">Correlation ID</th>
                      <th className="py-2 font-medium">Notes / Error</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.recentRuns.map((run) => (
                      <tr key={run.id}>
                        <td className="py-2 pr-3 whitespace-nowrap text-slate-700">{fmtTime(run.scheduledFor)}</td>
                        <td className="py-2 pr-3">
                          <StatusBadge status={run.status} />
                        </td>
                        <td className="py-2 pr-3 text-slate-600 font-mono-tech">{run.attempt}</td>
                        <td className="py-2 pr-3 text-slate-600 font-mono-tech">
                          {run.durationMs !== null ? `${run.durationMs}ms` : '—'}
                        </td>
                        <td className="py-2 pr-3 text-slate-500 font-mono-tech truncate max-w-[140px]" title={run.correlationId}>
                          {run.correlationId.slice(0, 12)}
                        </td>
                        <td className="py-2 text-slate-600 max-w-[260px] truncate" title={run.errorSummary ?? ''}>
                          {run.errorSummary ?? (run.taskId ? `task:${run.taskId.slice(0, 8)}` : '—')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
};
