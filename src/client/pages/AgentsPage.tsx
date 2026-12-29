import React, { useEffect, useState } from 'react';
import { Shield, Wrench, Ban } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatDateTime } from '../lib/api';
import type { AgentSummary } from '../../shared/types';

interface AgentMessage {
  id: string;
  task_id: string | null;
  from_agent_id: string;
  to_agent_id: string;
  message_type: string;
  claim_status: string;
  payload_json: string;
  created_at: string;
}

export const AgentsPage: React.FC = () => {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        const [a, m] = await Promise.all([
          apiRequest<{ agents: AgentSummary[] }>('/agents'),
          apiRequest<{ messages: AgentMessage[] }>('/agents/messages'),
        ]);
        setAgents(a.agents);
        setMessages(m.messages);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) {
    return <div className="glass-panel rounded-2xl p-8 text-sm text-slate-500">Loading specialist agents…</div>;
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Specialist Agents</h1>
        <p className="text-sm text-slate-500">
          8 isolated agents with independent least-privilege permission matrices and claim-verification discipline.
        </p>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {agents.map((agent) => (
          <article key={agent.id} className="glass-panel rounded-2xl p-5 space-y-3.5">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">{agent.name}</h2>
                <p className="text-xs font-medium text-sky-700">{agent.roleTitle}</p>
              </div>
              <StatusBadge status={agent.status} />
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">{agent.description}</p>

            <div className="grid grid-cols-3 gap-2 text-center text-xs">
              <div className="glass-card-subtle rounded-lg p-2">
                <p className="text-slate-400">Completed</p>
                <p className="font-semibold text-slate-800">{agent.metrics.completedTasks}</p>
              </div>
              <div className="glass-card-subtle rounded-lg p-2">
                <p className="text-slate-400">Approvals</p>
                <p className="font-semibold text-slate-800">{agent.metrics.awaitingApproval}</p>
              </div>
              <div className="glass-card-subtle rounded-lg p-2">
                <p className="text-slate-400">Failed</p>
                <p className="font-semibold text-slate-800">{agent.metrics.failedTasks}</p>
              </div>
            </div>

            {agent.currentAssignment && (
              <p className="rounded-lg bg-sky-50/70 border border-sky-200/60 px-3 py-1.5 text-xs text-sky-900">
                Current assignment: {agent.currentAssignment}
              </p>
            )}

            <div className="space-y-1.5 text-[11px]">
              <div className="flex items-start gap-1.5 text-slate-600">
                <Wrench className="h-3.5 w-3.5 shrink-0 text-sky-600 mt-0.5" />
                <span>
                  <strong className="text-slate-700">Tools:</strong> {agent.allowedTools.join(', ')}
                </span>
              </div>
              <div className="flex items-start gap-1.5 text-slate-600">
                <Ban className="h-3.5 w-3.5 shrink-0 text-rose-500 mt-0.5" />
                <span>
                  <strong className="text-slate-700">Denied:</strong> {agent.deniedActions.join(', ')}
                </span>
              </div>
              <div className="flex items-start gap-1.5 text-slate-500">
                <Shield className="h-3.5 w-3.5 shrink-0 text-slate-400 mt-0.5" />
                <span>Daily autonomous cost limit: ₦{agent.dailyCostLimitNgn.toLocaleString('en-NG')} (approval required)</span>
              </div>
            </div>
          </article>
        ))}
      </div>

      <section className="glass-panel rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-800">Inter-Agent Structured Messages</h2>
        {messages.length === 0 ? (
          <p className="text-xs text-slate-500">No inter-agent messages recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {messages.map((m) => (
              <div key={m.id} className="glass-card-subtle rounded-xl p-3 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-800">
                    {m.from_agent_id} → {m.to_agent_id} · <span className="font-mono-tech">{m.message_type}</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={m.claim_status} />
                    <span className="text-slate-400">{formatDateTime(m.created_at)}</span>
                  </div>
                </div>
                <pre className="overflow-x-auto text-[11px] text-slate-600 font-mono-tech">{m.payload_json}</pre>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
