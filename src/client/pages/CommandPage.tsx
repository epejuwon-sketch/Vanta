import React, { useState, useRef } from 'react';
import {
  Plus,
  AudioLines,
  ArrowUp,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShieldAlert,
  X,
} from 'lucide-react';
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

const MODES: Array<{ id: AutonomyMode; label: string }> = [
  { id: 'observe', label: 'Observe' },
  { id: 'plan', label: 'Plan' },
  { id: 'execute', label: 'Execute' },
  { id: 'optimise', label: 'Optimise' },
  { id: 'escalate', label: 'Escalate' },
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const activeTask =
    recentTasks.find((t) => t.status === 'running' || t.status === 'queued') ?? lastResult?.task ?? recentTasks[0] ?? null;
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
    setDrawerOpen(false);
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
    <div className="space-y-12">
      {/* Minimal Serene Hero Stage matching reference interface */}
      <section className="relative flex min-h-[70vh] flex-col items-center justify-center gap-10 px-2 pt-4 pb-6 text-center">
        <VantaOrb state={orbState} listening={listening} showStatusPill={false} />

        {/* Subtle status alerts only when relevant */}
        {killSwitchActive && (
          <div className="mx-auto flex max-w-md items-center gap-2.5 rounded-full border border-rose-200 bg-rose-50/90 px-4 py-2 text-xs font-medium text-rose-800 shadow-sm backdrop-blur-md">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>Emergency Stop active — execution suspended.</span>
          </div>
        )}

        {pendingApprovals > 0 && !killSwitchActive && (
          <button
            type="button"
            onClick={() => onNavigate('control')}
            className="mx-auto inline-flex items-center gap-2 rounded-full border border-amber-200/90 bg-amber-50/90 px-4 py-1.5 text-xs font-medium text-amber-800 shadow-sm backdrop-blur-md hover:bg-amber-100 transition-colors"
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            {pendingApprovals} approval{pendingApprovals === 1 ? '' : 's'} waiting for review →
          </button>
        )}

        {/* Floating Pill Command Bar */}
        <div className="relative w-full max-w-xl">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            className="vanta-pill-bar flex items-center gap-2 rounded-full px-3 py-2 sm:px-3.5 sm:py-2.5"
          >
            <button
              type="button"
              onClick={() => setDrawerOpen((v) => !v)}
              aria-label={drawerOpen ? 'Close quick commands' : 'Open quick commands and autonomy mode'}
              aria-expanded={drawerOpen}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                drawerOpen ? 'bg-slate-200/80 text-slate-900' : 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
              }`}
            >
              {drawerOpen ? <X className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
            </button>

            <input
              type="text"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={submitting ? 'Thinking & planning…' : listening ? 'Listening…' : 'Ask anything...'}
              aria-label="Command instruction"
              className="min-w-0 flex-1 bg-transparent px-1 py-1.5 text-sm sm:text-[15px] text-slate-900 placeholder:text-slate-500/80 focus:outline-none"
            />

            <button
              type="button"
              onClick={toggleVoice}
              aria-label={listening ? 'Stop voice input' : 'Start voice input'}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                listening
                  ? 'bg-sky-100 text-sky-700 animate-pulse'
                  : 'text-slate-600 hover:bg-slate-200/60 hover:text-slate-900'
              }`}
            >
              <AudioLines className="h-4.5 w-4.5" />
            </button>

            <button
              type="submit"
              disabled={submitting || command.trim().length < 3}
              aria-label="Send instruction to VANTA"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#5b6679] text-white shadow-sm hover:bg-[#3f4a5e] disabled:opacity-45 transition-colors"
            >
              <ArrowUp className="h-4 w-4 stroke-[2.2]" />
            </button>
          </form>

          {/* Compact Quick-Action Popover opened by + */}
          {drawerOpen && (
            <div className="glass-panel absolute left-0 right-0 top-full z-20 mt-3 rounded-3xl p-4 text-left space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 mr-1">Mode</span>
                {MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      mode === m.id
                        ? 'bg-[#3f4a5e] text-white'
                        : 'bg-white/70 text-slate-600 hover:bg-white hover:text-slate-900'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {EXAMPLE_COMMANDS.map((example) => (
                  <button
                    key={example}
                    type="button"
                    onClick={() => {
                      setCommand(example);
                      setDrawerOpen(false);
                    }}
                    className="rounded-xl bg-white/60 px-3 py-2 text-left text-xs text-slate-700 hover:bg-white hover:text-slate-950 transition-colors"
                  >
                    {example}
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div role="alert" className="mt-3 rounded-2xl border border-rose-200 bg-rose-50/90 px-4 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}
        </div>

        {/* Subtle status caption below pill */}
        <p className="text-[11px] font-medium text-slate-600/80 tracking-wide">
          {submitting
            ? 'VANTA is planning & checking policy gates…'
            : listening
              ? 'Speak your instruction — tap waveform to stop'
              : `Mode: ${mode} · Policy Engine active`}
        </p>
      </section>

      {/* Latest Execution Result & Active Task (below hero stage) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <section className="glass-panel rounded-3xl p-5 lg:col-span-2 space-y-4">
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
              No tasks recorded yet. Ask VANTA anything above to create a policy-checked execution plan.
            </p>
          ) : (
            <div className="space-y-4">
              <div className="glass-card-subtle rounded-2xl p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-medium text-slate-900">{activeTask.objective}</p>
                  <span className="font-mono-tech text-[11px] text-slate-500">
                    {activeTask.assignedAgentId} · {activeTask.riskTier}
                  </span>
                </div>
                <p className="text-xs text-slate-600">{activeTask.description}</p>
                {activeTask.finalOutcome && (
                  <pre className="whitespace-pre-wrap rounded-xl bg-white/70 border border-slate-200/60 p-3 text-xs text-slate-800 font-sans">
                    {activeTask.finalOutcome}
                  </pre>
                )}
                {activeTask.evidenceSummary && (
                  <div className="flex items-start gap-2 rounded-xl bg-emerald-50/75 border border-emerald-200/60 p-2.5 text-xs text-emerald-800">
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                    <span>{activeTask.evidenceSummary}</span>
                  </div>
                )}
                {activeTask.errorMessage && (
                  <div className="rounded-xl bg-rose-50/80 border border-rose-200/70 p-2.5 text-xs text-rose-800">
                    {activeTask.errorMessage}
                  </div>
                )}
              </div>

              {activeTask.steps && activeTask.steps.length > 0 && (
                <ol className="space-y-2.5">
                  {activeTask.steps.map((s) => {
                    let deliverable: string | null = null;
                    let generatedBy: string | null = null;
                    if (s.outputJson) {
                      try {
                        const parsed = JSON.parse(s.outputJson) as { deliverable?: unknown; generatedBy?: unknown };
                        if (typeof parsed.deliverable === 'string') deliverable = parsed.deliverable;
                        if (typeof parsed.generatedBy === 'string') generatedBy = parsed.generatedBy;
                      } catch {
                        // ignore non-JSON
                      }
                    }
                    return (
                      <li
                        key={s.id}
                        className="rounded-2xl border border-slate-200/60 bg-white/60 px-3.5 py-3 text-xs space-y-2"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="space-y-0.5">
                            <p className="font-medium text-slate-800">
                              {s.stepOrder}. {s.title}
                            </p>
                            <p className="text-slate-500">
                              Agent: <span className="font-medium text-slate-700">{s.agentId}</span> · Action:{' '}
                              <span className="font-mono-tech">{s.actionType}</span>
                              {generatedBy && (
                                <span className="ml-2 font-mono-tech text-[10px] text-sky-700">{generatedBy}</span>
                              )}
                            </p>
                            {s.evidenceSummary && <p className="text-emerald-700">{s.evidenceSummary}</p>}
                          </div>
                          <StatusBadge status={s.status} />
                        </div>
                        {deliverable && (
                          <pre className="whitespace-pre-wrap rounded-xl bg-white/85 border border-slate-200/70 p-3 text-[11px] leading-relaxed text-slate-800 font-sans">
                            {deliverable}
                          </pre>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          )}
        </section>

        <section className="glass-panel rounded-3xl p-5 space-y-3">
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
                <div key={t.id} className="glass-card-subtle rounded-2xl p-3 space-y-1.5">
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
