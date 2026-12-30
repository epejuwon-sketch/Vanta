import React, { useEffect, useState } from 'react';
import { Shield, Wrench, Ban, Play, Loader2 } from 'lucide-react';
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

interface DirectRunOutput {
  agentId: string;
  result: {
    success: boolean;
    evidenceSummary: string;
    output: Record<string, unknown>;
  };
}

export const AgentsPage: React.FC = () => {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [runningId, setRunningId] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, DirectRunOutput['result']>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  const load = async () => {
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
  };

  useEffect(() => {
    void load();
  }, []);

  const runAgent = async (agentId: string) => {
    setRunningId(agentId);
    setErrors((prev) => ({ ...prev, [agentId]: '' }));
    try {
      const res = await apiRequest<DirectRunOutput>(`/agents/${agentId}/run`, {
        method: 'POST',
        body: JSON.stringify({ prompt: (prompts[agentId] ?? '').trim() }),
      });
      setResults((prev) => ({ ...prev, [agentId]: res.result }));
      await load();
    } catch (err) {
      setErrors((prev) => ({ ...prev, [agentId]: (err as Error).message }));
    } finally {
      setRunningId(null);
    }
  };

  if (loading) {
    return <div className="glass-panel rounded-2xl p-8 text-sm text-slate-500">Loading specialist agents…</div>;
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Specialist Agents</h1>
        <p className="text-sm text-slate-600">
          8 isolated agents with independent least-privilege permission matrices, live Gemini execution when configured, and strict verification guardrails.
        </p>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {agents.map((agent) => {
          const out = results[agent.id];
          const deliverable = typeof out?.output?.deliverable === 'string' ? out.output.deliverable : null;
          const generatedBy = typeof out?.output?.generatedBy === 'string' ? out.output.generatedBy : null;
          const errMsg = errors[agent.id];
          return (
            <article key={agent.id} className="glass-panel rounded-3xl p-5 space-y-3.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">{agent.name}</h2>
                  <p className="text-xs font-medium text-sky-700">{agent.roleTitle}</p>
                </div>
                <StatusBadge status={agent.status} />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">{agent.description}</p>

              <div className="grid grid-cols-3 gap-2 text-center text-xs">
                <div className="glass-card-subtle rounded-xl p-2">
                  <p className="text-slate-400">Completed</p>
                  <p className="font-semibold text-slate-800">{agent.metrics.completedTasks}</p>
                </div>
                <div className="glass-card-subtle rounded-xl p-2">
                  <p className="text-slate-400">Approvals</p>
                  <p className="font-semibold text-slate-800">{agent.metrics.awaitingApproval}</p>
                </div>
                <div className="glass-card-subtle rounded-xl p-2">
                  <p className="text-slate-400">Failed</p>
                  <p className="font-semibold text-slate-800">{agent.metrics.failedTasks}</p>
                </div>
              </div>

              {/* Direct Agent Runner */}
              <div className="rounded-2xl bg-white/65 border border-slate-200/70 p-3 space-y-2">
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={prompts[agent.id] ?? ''}
                    onChange={(e) => setPrompts((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                    placeholder={`Task the ${agent.roleTitle} agent…`}
                    className="flex-1 min-w-0 rounded-xl border border-slate-200 bg-white/90 px-2.5 py-1.5 text-xs text-slate-900"
                  />
                  <button
                    type="button"
                    disabled={runningId === agent.id}
                    onClick={() => void runAgent(agent.id)}
                    className="inline-flex items-center gap-1 rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50 shrink-0"
                  >
                    {runningId === agent.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    Run
                  </button>
                </div>
                {errMsg && <p className="text-[11px] text-rose-700">{errMsg}</p>}
                {out && (
                  <div className="space-y-1.5 pt-1">
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span className="font-medium text-emerald-700">{out.evidenceSummary}</span>
                      {generatedBy && <span className="font-mono-tech shrink-0 ml-2">{generatedBy}</span>}
                    </div>
                    {deliverable && (
                      <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-xl bg-white/90 border border-slate-200/70 p-2.5 text-[11px] leading-relaxed text-slate-800 font-sans">
                        {deliverable}
                      </pre>
                    )}
                  </div>
                )}
              </div>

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
          );
        })}
      </div>

      <section className="glass-panel rounded-3xl p-5 space-y-3">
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
