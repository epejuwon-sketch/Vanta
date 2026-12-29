import React, { useEffect, useState } from 'react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatDateTime } from '../lib/api';
import type { TaskRecord } from '../../shared/types';

interface ActivityPayload {
  executionLogs: Array<{
    id: string;
    task_id: string | null;
    agent_id: string | null;
    level: string;
    event: string;
    details_json: string;
    created_at: string;
  }>;
  auditEvents: Array<{
    id: string;
    actor_id: string;
    actor_type: string;
    action: string;
    resource_type: string;
    resource_id: string | null;
    outcome: string;
    metadata_json: string;
    created_at: string;
  }>;
}

export const ActivityPage: React.FC<{ tasks: TaskRecord[] }> = ({ tasks }) => {
  const [data, setData] = useState<ActivityPayload | null>(null);
  const [tab, setTab] = useState<'tasks' | 'audit' | 'logs'>('tasks');

  useEffect(() => {
    void apiRequest<ActivityPayload>('/activity').then(setData);
  }, [tasks.length]);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Activity &amp; Audit History</h1>
          <p className="text-sm text-slate-500">Chronological, inspectable execution records and policy audit trail.</p>
        </div>
        <div className="inline-flex rounded-xl border border-white/80 bg-white/60 p-1 text-xs">
          {(['tasks', 'audit', 'logs'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`rounded-lg px-3 py-1.5 font-medium capitalize transition-colors ${
                tab === t ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t === 'audit' ? 'Policy Audit' : t}
            </button>
          ))}
        </div>
      </header>

      <section className="glass-panel rounded-2xl p-5">
        {tab === 'tasks' && (
          <div className="space-y-3">
            {tasks.length === 0 ? (
              <p className="text-sm text-slate-500">No task executions recorded yet.</p>
            ) : (
              tasks.map((t) => (
                <div key={t.id} className="glass-card-subtle rounded-xl p-4 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-slate-900">{t.objective}</p>
                    <div className="flex items-center gap-2">
                      <StatusBadge status={t.riskTier} />
                      <StatusBadge status={t.status} />
                    </div>
                  </div>
                  <p className="text-xs text-slate-600">{t.description}</p>
                  {t.evidenceSummary && <p className="text-xs text-emerald-700">Evidence: {t.evidenceSummary}</p>}
                  {t.errorMessage && <p className="text-xs text-rose-700">Reason: {t.errorMessage}</p>}
                  <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-slate-400 font-mono-tech">
                    <span>agent:{t.assignedAgentId}</span>
                    <span>planner:{t.plannerProvider}</span>
                    <span>{formatDateTime(t.createdAt)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'audit' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200/70 text-slate-500">
                <tr>
                  <th className="py-2 pr-3 font-medium">Time</th>
                  <th className="py-2 pr-3 font-medium">Actor</th>
                  <th className="py-2 pr-3 font-medium">Action</th>
                  <th className="py-2 pr-3 font-medium">Resource</th>
                  <th className="py-2 pr-3 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/50">
                {(data?.auditEvents ?? []).map((e) => (
                  <tr key={e.id}>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-slate-500">{formatDateTime(e.created_at)}</td>
                    <td className="py-2.5 pr-3 font-mono-tech text-slate-700">{e.actor_type}:{e.actor_id.slice(0, 12)}</td>
                    <td className="py-2.5 pr-3 font-mono-tech text-slate-800">{e.action}</td>
                    <td className="py-2.5 pr-3 text-slate-600">{e.resource_type}</td>
                    <td className="py-2.5 pr-3"><StatusBadge status={e.outcome} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'logs' && (
          <div className="space-y-2">
            {(data?.executionLogs ?? []).length === 0 ? (
              <p className="text-sm text-slate-500">No execution logs yet.</p>
            ) : (
              (data?.executionLogs ?? []).map((l) => (
                <div key={l.id} className="glass-card-subtle rounded-xl p-3 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono-tech font-medium text-slate-800">{l.event}</span>
                    <span className="text-[11px] text-slate-400">{formatDateTime(l.created_at)}</span>
                  </div>
                  <p className="text-[11px] text-slate-600 font-mono-tech break-all">{l.details_json}</p>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
};
