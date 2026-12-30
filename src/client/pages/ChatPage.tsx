import React, { useEffect, useRef, useState } from 'react';
import {
  Plus,
  AudioLines,
  ArrowUp,
  Copy,
  Check,
  KeyRound,
  Loader2,
  Sparkles,
  TrendingUp,
  BookOpen,
  Code2,
  AlertCircle,
  X,
  Brain,
} from 'lucide-react';
import { VantaOrb } from '../components/VantaOrb';
import { MarkdownText } from '../components/MarkdownText';

export interface ChatMessageItem {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  content: string;
  assistantId: string | null;
  providerId: string | null;
  model: string | null;
  latencyMs: number | null;
  needsApiKey: boolean;
  createdAt: string;
  savedMemoryTitle?: string | null;
}

export interface ChatAssistantOption {
  id: string;
  name: string;
  badge: string;
}

interface ChatPageProps {
  messages: ChatMessageItem[];
  loadingMessages: boolean;
  sending: boolean;
  error: string | null;
  hasLiveAi: boolean;
  activeAssistantId: string;
  assistants: ChatAssistantOption[];
  killSwitchActive: boolean;
  memoryCount?: number;
  onSelectAssistant: (id: string) => void;
  onSend: (text: string) => Promise<void>;
  onOpenApiKeyModal: () => void;
  onOpenMemoryModal?: () => void;
  onClearError: () => void;
}

const STARTERS = [
  {
    icon: Sparkles,
    label: 'Write & brainstorm',
    prompt: 'Help me brainstorm 5 clear launch ideas for CARAVAN this month.',
  },
  {
    icon: TrendingUp,
    label: 'Plan growth',
    prompt: 'Give me a simple 30-day plan to grow CARAVAN from pre-launch to our first 100 applicants.',
  },
  {
    icon: BookOpen,
    label: 'Research funding',
    prompt: 'What types of grants, scholarships, and fellowships should CARAVAN prioritize first?',
  },
  {
    icon: Code2,
    label: 'Help with code',
    prompt: 'Write a clean TypeScript helper that validates email addresses and explain how it works.',
  },
];

function providerShortLabel(providerId: string | null, model: string | null): string {
  if (!providerId || providerId === 'local_rule_planner') return 'Setup required';
  const name =
    providerId === 'gemini'
      ? 'Gemini'
      : providerId === 'openai'
        ? 'OpenAI'
        : providerId === 'anthropic'
          ? 'Claude'
          : providerId;
  return model && model !== 'setup-ready' ? `${name} · ${model}` : name;
}

export const ChatPage: React.FC<ChatPageProps> = ({
  messages,
  loadingMessages,
  sending,
  error,
  hasLiveAi,
  activeAssistantId,
  assistants,
  killSwitchActive,
  memoryCount = 0,
  onSelectAssistant,
  onSend,
  onOpenApiKeyModal,
  onOpenMemoryModal,
  onClearError,
}) => {
  const [input, setInput] = useState('');
  const [listening, setListening] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);

  const activeAssistant = assistants.find((a) => a.id === activeAssistantId) ?? {
    id: 'vanta',
    name: 'VANTA',
    badge: 'General AI',
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, sending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [input]);

  const submit = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || sending) return;
    setPlusOpen(false);
    if (!overrideText) setInput('');
    await onSend(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  const copyMessage = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard API unavailable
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
    if (!SpeechRec) return;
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
      if (transcript) setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const isEmpty = !loadingMessages && messages.length === 0;
  const orbState = killSwitchActive ? 'stopped' : sending ? 'busy' : 'operational';

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Scrollable Chat Stage */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-6">
        {loadingMessages ? (
          <div className="flex h-full items-center justify-center">
            <VantaOrb state="operational" size="sm" label="Loading chat…" />
          </div>
        ) : isEmpty ? (
          <div className="mx-auto flex min-h-full max-w-2xl flex-col items-center justify-center gap-6 py-4 text-center">
            <VantaOrb state={orbState} listening={listening} showStatusPill={false} />
            <div className="space-y-1.5">
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-white">
                What can I help with?
              </h1>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {activeAssistant.id === 'vanta'
                  ? 'Ask anything — writing, coding, research, planning, or CARAVAN.'
                  : `Chatting with ${activeAssistant.name} · ${activeAssistant.badge}`}
              </p>
            </div>

            {!hasLiveAi && (
              <button
                type="button"
                onClick={onOpenApiKeyModal}
                className="inline-flex items-center gap-2 rounded-full border border-sky-200 dark:border-sky-800 bg-white/85 dark:bg-slate-900/80 px-4 py-2 text-xs font-medium text-sky-800 dark:text-sky-300 shadow-sm backdrop-blur-md hover:bg-sky-50 dark:hover:bg-slate-800 transition-colors"
              >
                <KeyRound className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                <span>Add your Gemini, OpenAI, or Anthropic key to go live</span>
              </button>
            )}

            <div className="grid w-full grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 text-left">
              {STARTERS.map((s) => {
                const Icon = s.icon;
                return (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => void submit(s.prompt)}
                    className="group flex items-start gap-3 rounded-2xl border border-white/80 dark:border-slate-700/70 bg-white/70 dark:bg-slate-900/60 p-3.5 text-left shadow-sm backdrop-blur-md hover:bg-white dark:hover:bg-slate-800/90 hover:shadow transition-all"
                  >
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-sky-50 dark:bg-sky-900/40 text-sky-600 dark:text-sky-400 group-hover:bg-sky-100 dark:group-hover:bg-sky-900/70">
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{s.label}</p>
                      <p className="mt-0.5 line-clamp-2 text-[11.5px] text-slate-500 dark:text-slate-400">{s.prompt}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="mx-auto max-w-3xl space-y-5 py-6">
            {messages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div key={msg.id} className="flex justify-end">
                    <div className="max-w-[85%] sm:max-w-[75%] rounded-3xl rounded-br-lg bg-slate-900 dark:bg-sky-600 px-4 py-2.5 text-[14.5px] leading-relaxed text-white shadow-sm whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  </div>
                );
              }

              return (
                <div key={msg.id} className="flex items-start gap-2.5 sm:gap-3">
                  <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white dark:bg-slate-800 shadow-sm ring-1 ring-slate-200/80 dark:ring-slate-700">
                    <img src="/vanta-logo.png" alt="VANTA" className="h-7 w-7 object-cover" />
                  </div>
                  <div className="min-w-0 max-w-[88%] sm:max-w-[82%] space-y-1.5">
                    <div className="rounded-3xl rounded-tl-lg border border-white/95 dark:border-slate-700/80 bg-white/88 dark:bg-slate-900/82 px-4 py-3 shadow-sm shadow-slate-900/5 dark:shadow-black/30 backdrop-blur-md">
                      <MarkdownText content={msg.content} />
                    </div>
                    <div className="flex flex-wrap items-center gap-2 px-1">
                      {msg.savedMemoryTitle && (
                        <button
                          type="button"
                          onClick={onOpenMemoryModal}
                          className="inline-flex items-center gap-1 rounded-full border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-2.5 py-0.5 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 transition-colors"
                        >
                          <Brain className="h-3 w-3" />
                          Saved to memory
                        </button>
                      )}
                      {msg.needsApiKey && (
                        <button
                          type="button"
                          onClick={onOpenApiKeyModal}
                          className="inline-flex items-center gap-1.5 rounded-full bg-sky-600 px-3 py-1 text-[11px] font-semibold text-white shadow-sm hover:bg-sky-700 transition-colors"
                        >
                          <KeyRound className="h-3 w-3" />
                          Add AI Key
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void copyMessage(msg.id, msg.content)}
                        className="inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] text-slate-500 dark:text-slate-400 hover:bg-white/80 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200 transition-colors"
                        aria-label="Copy response"
                      >
                        {copiedId === msg.id ? (
                          <Check className="h-3 w-3 text-emerald-500" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedId === msg.id ? 'Copied' : 'Copy'}
                      </button>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {providerShortLabel(msg.providerId, msg.model)}
                        {msg.latencyMs ? ` · ${msg.latencyMs}ms` : ''}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}

            {sending && (
              <div className="flex items-start gap-2.5 sm:gap-3">
                <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white dark:bg-slate-800 shadow-sm ring-1 ring-slate-200/80 dark:ring-slate-700">
                  <Loader2 className="h-4 w-4 animate-spin text-sky-500" />
                </div>
                <div className="inline-flex items-center gap-1.5 rounded-3xl rounded-tl-lg border border-white/95 dark:border-slate-700/80 bg-white/85 dark:bg-slate-900/80 px-4 py-3 shadow-sm backdrop-blur-md">
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-bounce [animation-delay:-0.2s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-bounce [animation-delay:-0.1s]" />
                  <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-bounce" />
                </div>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Elevated Bottom Floating Pill Composer */}
      <div
        className="shrink-0 px-3 pt-2 sm:px-6"
        style={{ paddingBottom: 'max(2.75rem, calc(env(safe-area-inset-bottom) + 1.5rem))' }}
      >
        <div className="relative mx-auto max-w-3xl space-y-2">
          {error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/95 dark:bg-rose-950/90 px-3.5 py-2 text-xs text-rose-800 dark:text-rose-200 shadow-sm"
            >
              <span className="inline-flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                {error}
              </span>
              <button
                type="button"
                onClick={onClearError}
                className="rounded-lg p-0.5 hover:bg-rose-100 dark:hover:bg-rose-900"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {plusOpen && (
            <div className="absolute bottom-full left-0 mb-2 w-64 rounded-2xl border border-white/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-2 shadow-xl shadow-slate-900/10 backdrop-blur-xl z-20">
              <button
                type="button"
                onClick={() => {
                  setPlusOpen(false);
                  onOpenApiKeyModal();
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <KeyRound className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                <span>{hasLiveAi ? 'Manage AI Keys' : 'Add AI Key (Gemini / OpenAI)'}</span>
              </button>
              {onOpenMemoryModal && (
                <button
                  type="button"
                  onClick={() => {
                    setPlusOpen(false);
                    onOpenMemoryModal();
                  }}
                  className="flex w-full items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Brain className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                    <span>Memory</span>
                  </span>
                  <span className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                    {memoryCount}
                  </span>
                </button>
              )}
              <div className="my-1.5 border-t border-slate-100 dark:border-slate-800" />
              <p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Switch assistant
              </p>
              <div className="max-h-52 overflow-y-auto space-y-0.5">
                {assistants.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      onSelectAssistant(a.id);
                      setPlusOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-1.5 text-left text-xs transition-colors ${
                      a.id === activeAssistantId
                        ? 'bg-sky-50 dark:bg-sky-900/50 font-semibold text-sky-800 dark:text-sky-300'
                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    <span>{a.name}</span>
                    <span className="text-[10px] text-slate-400">{a.badge}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            className="flex items-end gap-2 rounded-[28px] border border-white/90 dark:border-slate-700/90 bg-white/88 dark:bg-slate-900/88 px-2.5 py-2 shadow-xl shadow-slate-900/8 dark:shadow-black/40 backdrop-blur-xl ring-1 ring-slate-200/60 dark:ring-slate-700/60 focus-within:ring-sky-400/80 transition-all"
          >
            <button
              type="button"
              onClick={() => setPlusOpen((v) => !v)}
              aria-label="More options"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-white transition-colors"
            >
              <Plus className="h-4 w-4" />
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                activeAssistant.id === 'vanta'
                  ? 'Message VANTA...'
                  : `Message ${activeAssistant.name}...`
              }
              className="max-h-40 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[14.5px] leading-snug text-slate-900 dark:text-white placeholder:text-slate-400 outline-none"
            />

            <button
              type="button"
              onClick={toggleVoice}
              aria-label="Voice input"
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                listening
                  ? 'bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300'
                  : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-white'
              }`}
            >
              <AudioLines className="h-4 w-4" />
            </button>

            <button
              type="submit"
              disabled={!input.trim() || sending}
              aria-label="Send message"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-900 dark:bg-sky-500 text-white shadow-sm hover:bg-slate-800 dark:hover:bg-sky-400 disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-500 transition-colors"
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
            </button>
          </form>

          <p className="text-center text-[11px] text-slate-500 dark:text-slate-400">
            {hasLiveAi
              ? 'VANTA can make mistakes. Verify important details.'
              : 'Ready for your AI key — click Add AI Key anytime to connect Gemini, OpenAI, or Anthropic.'}
          </p>
        </div>
      </div>
    </div>
  );
};
