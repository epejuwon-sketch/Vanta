import React, { useState, useRef } from 'react';
import { Mic, MicOff, Send, AlertTriangle, CheckCircle2, Clock, ShieldAlert } from 'lucide-react';
import { VantaOrb } from '../components/VantaOrb';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatDateTime } from '../lib/api';
import type { AutonomyMode, TaskRecord } from '../../shared/types';

interface CommandResponse {
  task: TaskRecord;
  duplicate: boolean;
  warnings: string[];
  plannerNote: string;
  approvalId: string | null;
}

interface CommandPageProps {
  killSwitchActive: boolean;
  pendingApprovals: number;
  recentTasks: TaskRecord[];
  onRefresh: () => void;
  onNavigate: (page: string) => void;
}

const EXAMPLE_COMMANDS = [
  'Prepare a growth strategy for CARAVAN',
  'Research 20 potential institutional partners',
  'Audit our funding opportunities verification backlog',
  'Prepare tomorrow’s operational briefing',
  'Review our ₦100,000 marketing budget proposal',
  'Inspect repository health and security posture',
];

export const CommandPage: React.FC<CommandPageProps> = ({
  killSwitchActive,
  pendingApprovals,
  recentTasks,
  onRefresh,
  onNavigate,
}) => {
  const [command, setCommand] = useState('');
  const [mode, setMode] = useState<AutonomyMode>('execute');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<CommandResponse | null>(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const activeTask = recentTasks.find((t) => t.status === 'running' || t.status === 'queued') ?? lastResult?.task ?? recentTasks[0] ?? null;
  const orbState = killSwitchActive
    ? 'stopped'
    : submitting || activeTask?.status === 'running'
      ? 'busy'
      : pendingApprovals > 0
        ? 'approval'
        : 'operational';

  const submit = async (overrideText?: string) => {
    const text = (overrideText ?? command).trim();
    if (text.length < 3) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiRequest<CommandResponse>('/command', {
        method: 'POST',
        body: JSON.stringify({ command: text, mode, priority: 'medium', workspaceId: 'caravan' }),
      });
      setLastResult(res);
      if (!overrideText) setCommand('');
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const toggleVoice = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onend: () => void;
        onerror: () => void;
        start: () => void;
        stop: () => void;
      };
    };
    const SpeechRec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Voice input is not supported in this browser. Type your instruction instead.');
      return;
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-GB';
    rec.interimResults = false;
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript ?? '';
      if (transcript) setCommand((prev) => (prev ? `${prev} ${transcript}` : transcript));
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  return (
    <div className="space-y-6">
      {/* Hero Command Stage */}
      <section className="glass-panel rounded-3xl p-6 sm:p-10 text-center">
        <div className="mx-auto max-w-2xl space-y-6">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-sky-700/80">
              Command Centre · CARAVAN Pre-Launch
            </p>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900">
              Intelligence that executes. Autonomy with control.
            </h1>
          </div>

          <div className="py-2 flex justify-center">
            <VantaOrb state={orbState} />
          </div>

          {killSwitchActive && (
            <div className="mx-auto flex max-w-lg items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-3 text-left text-sm text-rose-800">
              <ShieldAlert className="h-5 w-5 shrink-0" />
              <span>
                Global Emergency Stop is active. Autonomous execution is suspended until reactivated in Control.
              </span>
            </div>
          )}

          {pendingApprovals > 0 && !killSwitchActive && (
            <button
              type="button"
              onClick={() => onNavigate('control')}
              className="mx-auto inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50/90 px-4 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 transition-colors"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              {pendingApprovals} pending approval{pendingApprovals === 1 ? '' : 's'} waiting for review →
            </button>
          )}

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            className="space-y-3"
          >
            <div className="flex flex-col sm:flex-row gap-2 rounded-2xl border border-white/90 bg-white/80 p-2 shadow-sm">
              <input
                type="text"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="Instruct VANTA… e.g. Plan CARAVAN growth strategy"
                aria-label="Command instruction"
                className="flex-1 bg-transparent px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
              <div className="flex items-center justify-end gap-1.5">
                <select
                  aria-label="Autonomy mode"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as AutonomyMode)}
                  className="rounded-xl border border-slate-200/80 bg-slate-50/90 px-2.5 py-2 text-xs font-medium text-slate-700"
                >
                  <option value="observe">Observe</option>
                  <option value="plan">Plan</option>
                  <option value="execute">Execute</option>
                  <option value="optimise">Optimise</option>
                  <option value="escalate">Escalate</option>
                </select>
                <button
                  type="button"
                  onClick={toggleVoice}
                  aria-label={listening ? 'Stop voice input' : 'Start voice input'}
                  className={`inline-flex h-9 w-9 items-center justify-center rounded-xl border transition-colors ${
                    listening
                      ? 'border-rose-300 bg-rose-50 text-rose-600'
                      : 'border-slate-200/80 bg-white text-slate-600 hover:bg-sky-50 hover:text-sky-700'
                  }`}
                >
                  {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
                <button
                  type="submit"
                  disabled={submitting || command.trim().length < 3}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-sky-700 disabled:opacity-50 transition-colors"
                >
                  <Send className="h-3.5 w-3.5" />
                  {submitting ? 'Planning…' : 'Execute'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap justify-center gap-2 pt-1">
              {EXAMPLE_COMMANDS.map((example) => (
                <button
                  key={example}
                  type="button"
                  onClick={() => setCommand(example)}
                  className="rounded-full border border-slate-200/70 bg-white/60 px-3 py-1 text-xs text-slate-600 hover:border-sky-300 hover:bg-sky-50/80 hover:text-sky-800 transition-colors"
                >
                  {example}
                </button>
              ))}
            </div>
          </form>

          {error && (
            <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-700">
              {error}
            </div>
          )}
        </div>
      </section>

      {/* Latest Execution Result & Active Task */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <section className="glass-panel rounded-2xl p-5 lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-800">Active Objective &amp; Execution Steps</h2>
            {activeTask && <StatusBadge status={activeTask.status} />}
          </div>

          {lastResult?.warnings && lastResult.warnings.length > 0 && (
            <div className="space-y-1.5">
              {lastResult.warnings.map((w, i) => (
                <div
                  key={i}
                  className="rounded-xl border border-amber-200/80 bg-amber-50/80 px-3 py-2 text-xs text-amber-800"
                >
                  {w}
                </div>
              ))}
            </div>
          )}

          {!activeTask ? (
            <p className="text-sm text-slate-500">
              No tasks recorded yet. Submit a natural-language instruction above to create a policy-checked execution plan.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="glass-card-subtle rounded-xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-slate-900">{activeTask.objective}</p>
                  <span className="font-mono-tech text-[11px] text-slate-400">
                    {activeTask.assignedAgentId} · {activeTask.riskTier}
                  </span>
                </div>
                <p className="text-xs text-slate-600">{activeTask.description}</p>
                {activeTask.evidenceSummary && (
                  <div className="flex items-start gap-2 rounded-lg bg-emerald-50/70 border border-emerald-200/60 p-2.5 text-xs text-emerald-800">
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{activeTask.evidenceSummary}</span>
                  </div>
                )}
                {activeTask.errorMessage && (
                  <div className="rounded-lg bg-rose-50/80 border border-rose-200/70 p-2.5 text-xs text-rose-800">
                    {activeTask.errorMessage}
                  </div>
                )}
              </div>

              {activeTask.steps && activeTask.steps.length > 0 && (
                <ol className="space-y-2">
                  {activeTask.steps.map((s) => (
                    <li
                      key={s.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-slate-200/60 bg-white/55 px-3.5 py-2.5 text-xs"
                    >
                      <div className="space-y-0.5">
                        <p className="font-medium text-slate-800">
                          {s.stepOrder}. {s.title}
                        </p>
                        <p className="text-slate-500">
                          Agent: <span className="font-medium text-slate-700">{s.agentId}</span> · Action:{' '}
                          <span className="font-mono-tech">{s.actionType}</span>
                        </p>
                        {s.evidenceSummary && <p className="text-emerald-700">{s.evidenceSummary}</p>}
                      </div>
                      <StatusBadge status={s.status} />
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </section>

        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">Recent Task Queue</h2>
            <button
              type="button"
              onClick={() => onNavigate('activity')}
              className="text-xs font-medium text-sky-700 hover:underline"
            >
              View all
            </button>
          </div>
          {recentTasks.length === 0 ? (
            <p className="text-xs text-slate-500">Queue is currently empty.</p>
          ) : (
            <div className="space-y-2.5">
              {recentTasks.slice(0, 6).map((t) => (
                <div key={t.id} className="glass-card-subtle rounded-xl p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-800 line-clamp-1">{t.objective}</span>
                    <StatusBadge status={t.status} />
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>{t.assignedAgentId}</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {formatDateTime(t.createdAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
