import React from 'react';
import { Activity, AlertCircle, Bot, CheckCircle2, Database, ShieldCheck, Wallet } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { formatDateTime, formatNgn } from '../lib/api';
import type { AIProviderStatus, KillSwitchState } from '../../shared/types';

export interface OverviewPayload {
  systemStatus: string;
  killSwitch: KillSwitchState;
  runtimeHonesty: {
    continuousExecution: string;
    liveLlmConfigured: boolean;
    databaseMode: string;
    caravanAnalyticsStatus: string;
    billingEnabled: boolean;
  };
  metrics: {
    activeAgents: number;
    totalAgents: number;
    queuedTasks: number;
    runningTasks: number;
    completedTasks: number;
    failedTasks: number;
    blockedTasks: number;
    pendingApprovals: number;
    memoryRecords: number;
    fundingOpportunities: number;
    prospects: number;
  };
  caravan: {
    lifecycleStage: string;
    visitors: number | null;
    registrations: number | null;
    activeUsers: number | null;
    paidCustomers: number | null;
    revenueNgn: number | null;
    analyticsNote: string;
  };
  budgetTotals: {
    allocatedNgn: number;
    committedNgn: number;
    actualNgn: number;
    remainingNgn: number;
  };
  notifications: Array<{
    id: string;
    severity: string;
    title: string;
    message: string;
    created_at: string;
  }>;
  providers: AIProviderStatus[];
}

export const OverviewPage: React.FC<{ data: OverviewPayload | null; onNavigate: (p: string) => void }> = ({
  data,
  onNavigate,
}) => {
  if (!data) {
    return <div className="glass-panel rounded-2xl p-8 text-sm text-slate-500">Loading system overview…</div>;
  }

  const statCards = [
    { label: 'System Status', value: data.systemStatus === 'stopped' ? 'Stopped' : 'Online', icon: ShieldCheck, badge: data.systemStatus },
    { label: 'Agents Ready', value: `${data.metrics.activeAgents}/${data.metrics.totalAgents}`, sub: 'active / total', icon: Bot },
    { label: 'Completed Tasks', value: String(data.metrics.completedTasks), sub: `${data.metrics.queuedTasks + data.metrics.runningTasks} in flight`, icon: CheckCircle2 },
    { label: 'Pending Approvals', value: String(data.metrics.pendingApprovals), sub: `${data.metrics.blockedTasks} blocked by policy`, icon: AlertCircle },
    { label: 'Memory Records', value: String(data.metrics.memoryRecords), sub: 'provenance tracked', icon: Database },
    { label: 'Budget Remaining', value: formatNgn(data.budgetTotals.remainingNgn), sub: 'planning proposal only', icon: Wallet },
  ];

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">System Overview</h1>
          <p className="text-sm text-slate-500">Live operational telemetry and CARAVAN pre-launch posture.</p>
        </div>
        <StatusBadge status={data.systemStatus} />
      </header>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {statCards.map((c) => {
          const Icon = c.icon;
          return (
            <div key={c.label} className="glass-panel rounded-2xl p-5 flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-slate-500">{c.label}</p>
                <p className="mt-1.5 text-2xl font-semibold text-slate-900">{c.value}</p>
                {c.sub && <p className="mt-1 text-xs text-slate-500">{c.sub}</p>}
              </div>
              <div className="rounded-xl bg-sky-100/80 p-2.5 text-sky-700">
                <Icon className="h-5 w-5" />
              </div>
            </div>
          );
        })}
      </div>

      {/* Honest Runtime & CARAVAN Performance */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">CARAVAN Performance</h2>
            <StatusBadge status="pre_launch" />
          </div>
          <p className="text-xs text-slate-600">{data.caravan.analyticsNote}</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
            {[
              ['Visitors', data.caravan.visitors],
              ['Registrations', data.caravan.registrations],
              ['Active Users', data.caravan.activeUsers],
              ['Paid Customers', data.caravan.paidCustomers],
              ['Revenue', data.caravan.revenueNgn],
              ['Prospects Tracked', data.metrics.prospects],
            ].map(([label, val]) => (
              <div key={String(label)} className="glass-card-subtle rounded-xl p-3">
                <p className="text-slate-500">{label}</p>
                <p className="mt-1 font-semibold text-slate-800">
                  {val === null ? 'Unavailable' : String(val)}
                </p>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onNavigate('caravan')}
            className="text-xs font-medium text-sky-700 hover:underline"
          >
            Open CARAVAN Workspace →
          </button>
        </section>

        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">Runtime &amp; Transparency Status</h2>
            <Activity className="h-4 w-4 text-sky-600" />
          </div>
          <ul className="space-y-2.5 text-xs text-slate-600">
            <li className="glass-card-subtle rounded-xl p-3">
              <strong className="text-slate-800">Continuous Execution:</strong> {data.runtimeHonesty.continuousExecution}
            </li>
            <li className="glass-card-subtle rounded-xl p-3">
              <strong className="text-slate-800">Database:</strong> {data.runtimeHonesty.databaseMode}
            </li>
            <li className="glass-card-subtle rounded-xl p-3 flex items-center justify-between gap-2">
              <span>
                <strong className="text-slate-800">External LLM Provider:</strong>{' '}
                {data.providers.some((p) => p.id !== 'local_rule_planner' && p.verified)
                  ? 'Live-verified server-side'
                  : data.runtimeHonesty.liveLlmConfigured
                    ? 'Configured, awaiting live verification'
                    : 'Not configured — deterministic local planner active'}
              </span>
              <StatusBadge
                status={
                  data.providers.some((p) => p.id !== 'local_rule_planner' && p.verified)
                    ? 'operational'
                    : data.runtimeHonesty.liveLlmConfigured
                      ? 'partially_operational'
                      : 'awaiting_configuration'
                }
              />
            </li>
            <li className="glass-card-subtle rounded-xl p-3 flex items-center justify-between gap-2">
              <span>
                <strong className="text-slate-800">CARAVAN Billing:</strong> Disabled (pre-launch)
              </span>
              <StatusBadge status="unavailable" />
            </li>
          </ul>
        </section>
      </div>

      {/* Alerts */}
      <section className="glass-panel rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-800">Recent Alerts &amp; Notices</h2>
        {data.notifications.length === 0 ? (
          <p className="text-xs text-slate-500">No alerts recorded.</p>
        ) : (
          <div className="space-y-2">
            {data.notifications.map((n) => (
              <div key={n.id} className="glass-card-subtle rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-slate-800">{n.title}</p>
                  <p className="text-xs text-slate-600">{n.message}</p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={n.severity === 'critical' ? 'critical' : n.severity === 'warning' ? 'high' : 'low'} label={n.severity} />
                  <span className="text-[11px] text-slate-400">{formatDateTime(n.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
