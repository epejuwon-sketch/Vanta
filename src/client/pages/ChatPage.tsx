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
  Paperclip,
  Globe,
  Image as ImageIcon,
  FileText,
  Download,
  ExternalLink,
  Volume2,
  Square,
  Music,
  Film,
  Zap,
  ChevronDown,
  ChevronRight,
  ShieldCheck,
  Activity,
} from 'lucide-react';
import { VantaOrb } from '../components/VantaOrb';
import { MarkdownText } from '../components/MarkdownText';
import { VoiceModeModal, stripMarkdownForSpeech } from '../components/VoiceModeModal';

export interface ChatToolStep {
  id: string;
  name: string;
  label: string;
  status: 'completed' | 'blocked' | 'error';
  summary: string;
  latencyMs: number;
}

export interface ChatHudStats {
  tasksCount: number;
  pendingApprovalsCount: number;
  activeSchedulesCount: number;
  specialistAgentsCount: number;
}

export interface ChatAttachmentMeta {
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'audio' | 'video' | 'file';
  previewDataUrl?: string | null;
}

export interface ChatAttachmentPayload {
  name: string;
  mimeType: string;
  sizeBytes: number;
  base64Data: string;
  previewDataUrl?: string | null;
}

export interface ChatWebSource {
  title: string;
  url: string;
  domain: string;
  snippet?: string;
}

export interface ChatRelatedImage {
  title: string;
  imageUrl: string;
  sourceUrl: string;
  attribution: string;
}

export interface ChatSourcesPayload {
  websites: ChatWebSource[];
  images: ChatRelatedImage[];
  searchQueries: string[];
}

export interface ChatMediaItem {
  kind: 'image';
  mimeType: string;
  dataUrl: string;
  prompt: string;
  model: string;
  caption?: string;
}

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
  attachments?: ChatAttachmentMeta[];
  sources?: ChatSourcesPayload | null;
  media?: ChatMediaItem[];
  toolSteps?: ChatToolStep[];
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
  hud?: ChatHudStats | null;
  onSelectAssistant: (id: string) => void;
  onSend: (
    text: string,
    options?: { attachments?: ChatAttachmentPayload[]; webSearch?: boolean | 'auto' },
  ) => Promise<{ reply?: string; error?: string; toolSteps?: ChatToolStep[] }>;
  onGenerateImage?: (prompt: string) => Promise<void>;
  onOpenApiKeyModal: () => void;
  onOpenMemoryModal?: () => void;
  onClearError: () => void;
}

const MAX_FILES = 4;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const STARTERS = [
  {
    icon: Sparkles,
    label: 'Morning briefing',
    prompt: 'Give me my full JARVIS status briefing right now — system health, tasks, budget, and next best move.',
  },
  {
    icon: TrendingUp,
    label: 'Dispatch agents',
    prompt: 'Have the Growth Agent build a sharp 30-day plan to take CARAVAN from pre-launch to our first 100 applicants.',
  },
  {
    icon: BookOpen,
    label: 'Research with sources',
    prompt: 'Search websites and show pictures about venture capital and startup grants in Africa.',
  },
  {
    icon: Code2,
    label: 'Generate a file',
    prompt: 'Generate a downloadable HTML landing page file for CARAVAN pre-launch waitlist.',
  },
];

const ToolStepsBar: React.FC<{ steps: ChatToolStep[] }> = ({ steps }) => {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const totalMs = steps.reduce((sum, s) => sum + (s.latencyMs || 0), 0);
  const hasBlocked = steps.some((s) => s.status === 'blocked');
  const hasError = steps.some((s) => s.status === 'error');

  return (
    <div className="overflow-hidden rounded-2xl border border-sky-200/70 dark:border-sky-800/60 bg-sky-50/75 dark:bg-slate-900/75 backdrop-blur-md">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-[11px] font-medium text-sky-900 dark:text-sky-200 hover:bg-sky-100/60 dark:hover:bg-slate-800/80 transition-colors"
      >
        <span className="inline-flex items-center gap-1.5">
          {hasBlocked ? (
            <ShieldCheck className="h-3.5 w-3.5 text-amber-500" />
          ) : (
            <Zap className={`h-3.5 w-3.5 ${hasError ? 'text-rose-500' : 'text-sky-600 dark:text-sky-400'}`} />
          )}
          <span>
            {steps.length} action{steps.length === 1 ? '' : 's'} executed
          </span>
          <span className="text-[10px] text-slate-500 dark:text-slate-400">
            · {totalMs}ms
          </span>
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5 opacity-70" /> : <ChevronRight className="h-3.5 w-3.5 opacity-70" />}
      </button>
      {open && (
        <div className="border-t border-sky-200/60 dark:border-slate-800 px-3 py-2 space-y-1.5">
          {steps.map((s) => (
            <div key={s.id} className="flex items-start justify-between gap-2 text-[11px]">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      s.status === 'completed'
                        ? 'bg-emerald-500'
                        : s.status === 'blocked'
                          ? 'bg-amber-500'
                          : 'bg-rose-500'
                    }`}
                  />
                  {s.label}
                </p>
                <p className="ml-3 truncate text-[10.5px] text-slate-500 dark:text-slate-400">{s.summary}</p>
              </div>
              <span className="shrink-0 font-mono text-[10px] text-slate-400">{s.latencyMs}ms</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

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

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      resolve(comma !== -1 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function downloadDataUrl(dataUrl: string, filename: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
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
  hud,
  onSelectAssistant,
  onSend,
  onGenerateImage,
  onOpenApiKeyModal,
  onOpenMemoryModal,
  onClearError,
}) => {
  const [input, setInput] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachmentPayload[]>([]);
  const [webSearchMode, setWebSearchMode] = useState<'auto' | 'on' | 'off'>('auto');
  const [imageMode, setImageMode] = useState(false);
  const [voiceModalOpen, setVoiceModalOpen] = useState(false);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [plusOpen, setPlusOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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

  const attachFiles = async (fileList: FileList | File[]) => {
    setLocalError(null);
    const incoming = Array.from(fileList);
    if (!incoming.length) return;
    const room = MAX_FILES - pendingAttachments.length;
    if (room <= 0) {
      setLocalError(`You can attach up to ${MAX_FILES} files per message.`);
      return;
    }
    const added: ChatAttachmentPayload[] = [];
    for (const file of incoming.slice(0, room)) {
      if (file.size > MAX_FILE_BYTES) {
        setLocalError(`${file.name} is larger than 5 MB.`);
        continue;
      }
      const mimeType = file.type || (file.name.endsWith('.md') ? 'text/markdown' : file.name.endsWith('.csv') ? 'text/csv' : 'text/plain');
      try {
        const base64Data = await readFileAsBase64(file);
        added.push({
          name: file.name,
          mimeType,
          sizeBytes: file.size,
          base64Data,
          previewDataUrl: mimeType.startsWith('image/') ? `data:${mimeType};base64,${base64Data}` : null,
        });
      } catch {
        setLocalError(`Could not read ${file.name}.`);
      }
    }
    if (added.length > 0) {
      setPendingAttachments((prev) => [...prev, ...added]);
      setImageMode(false);
    }
  };

  const submit = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if ((!text && pendingAttachments.length === 0) || sending) return;
    setPlusOpen(false);
    setLocalError(null);

    if (imageMode && onGenerateImage && text && !overrideText) {
      setInput('');
      setImageMode(false);
      await onGenerateImage(text);
      return;
    }

    const attachmentsToSend = overrideText ? [] : pendingAttachments;
    if (!overrideText) {
      setInput('');
      setPendingAttachments([]);
    }
    await onSend(text, {
      attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
      webSearch: webSearchMode === 'on' ? true : webSearchMode === 'off' ? false : 'auto',
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files ?? []);
    if (files.length > 0) {
      e.preventDefault();
      void attachFiles(files);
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

  const toggleReadAloud = (msgId: string, text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (speakingMsgId === msgId) {
      window.speechSynthesis.cancel();
      setSpeakingMsgId(null);
      return;
    }
    window.speechSynthesis.cancel();
    const clean = stripMarkdownForSpeech(text);
    if (!clean) return;
    const utter = new SpeechSynthesisUtterance(clean);
    utter.rate = 1.02;
    utter.onend = () => setSpeakingMsgId(null);
    utter.onerror = () => setSpeakingMsgId(null);
    setSpeakingMsgId(msgId);
    window.speechSynthesis.speak(utter);
  };

  const cycleWebSearch = () => {
    setWebSearchMode((prev) => (prev === 'auto' ? 'on' : prev === 'on' ? 'off' : 'auto'));
  };

  const isEmpty = !loadingMessages && messages.length === 0;
  const orbState = killSwitchActive ? 'stopped' : sending ? 'busy' : 'operational';
  const displayedError = localError ?? error;

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (e.dataTransfer.files?.length) void attachFiles(e.dataTransfer.files);
      }}
    >
      {/* Hidden multi-media file picker */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,audio/*,video/*,application/pdf,.txt,.md,.csv,.json,.js,.ts,.tsx,.py,.html,.css,.sql,.xml"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void attachFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Drag & drop overlay */}
      {dragging && (
        <div className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-3xl border-2 border-dashed border-sky-400 bg-sky-50/85 dark:bg-sky-950/80 backdrop-blur-md">
          <div className="flex flex-col items-center gap-2 text-sky-800 dark:text-sky-200">
            <Paperclip className="h-7 w-7" />
            <p className="text-sm font-semibold">Drop images, audio, video, or files to attach</p>
          </div>
        </div>
      )}

      {/* Scrollable Chat Stage */}
      <div className="flex-1 overflow-y-auto px-3 sm:px-6">
        {loadingMessages ? (
          <div className="flex h-full items-center justify-center">
            <VantaOrb state="operational" size="sm" label="Loading chat…" />
          </div>
        ) : isEmpty ? (
          <div className="mx-auto flex min-h-full max-w-2xl flex-col items-center justify-center gap-3.5 py-2 text-center">
            {/* Minimal live system HUD telemetry pill */}
            <div className="inline-flex items-center gap-2 rounded-full border border-white/80 dark:border-slate-700/80 bg-white/65 dark:bg-slate-900/70 px-3 py-1 text-[10.5px] font-medium text-slate-600 dark:text-slate-300 shadow-sm backdrop-blur-md">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  killSwitchActive ? 'bg-rose-500' : hasLiveAi ? 'bg-emerald-500 animate-pulse' : 'bg-sky-500'
                }`}
              />
              <Activity className="h-3 w-3 text-sky-600 dark:text-sky-400" />
              <span>
                {killSwitchActive
                  ? 'Emergency Stop Active'
                  : `${hud?.specialistAgentsCount ?? 8} agents · ${memoryCount} memories${
                      hud?.activeSchedulesCount ? ` · ${hud.activeSchedulesCount} scheduled` : ''
                    }${hud?.pendingApprovalsCount ? ` · ${hud.pendingApprovalsCount} pending` : ''}`}
              </span>
            </div>

            <div className="my-1 flex h-44 w-44 sm:h-48 sm:w-48 items-center justify-center scale-[0.72] sm:scale-[0.76]">
              <VantaOrb state={orbState} listening={voiceModalOpen} showStatusPill={false} />
            </div>

            <div className="space-y-1">
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-900 dark:text-white">
                What can I help with?
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                {activeAssistant.id === 'vanta'
                  ? 'Autonomous tools, specialist agents, voice, media, files, and live research.'
                  : `Chatting with ${activeAssistant.name} · ${activeAssistant.badge}`}
              </p>
            </div>

            {!hasLiveAi && (
              <button
                type="button"
                onClick={onOpenApiKeyModal}
                className="inline-flex items-center gap-2 rounded-full border border-sky-200 dark:border-sky-800 bg-white/85 dark:bg-slate-900/80 px-4 py-1.5 text-xs font-medium text-sky-800 dark:text-sky-300 shadow-sm backdrop-blur-md hover:bg-sky-50 dark:hover:bg-slate-800 transition-colors"
              >
                <KeyRound className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                <span>Add your Gemini, OpenAI, or Anthropic key to go live</span>
              </button>
            )}

            <div className="grid w-full grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5 text-left">
              {STARTERS.map((s) => {
                const Icon = s.icon;
                return (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => void submit(s.prompt)}
                    className="group flex items-start gap-2.5 rounded-2xl border border-white/80 dark:border-slate-700/70 bg-white/70 dark:bg-slate-900/60 p-2.5 text-left shadow-sm backdrop-blur-md hover:bg-white dark:hover:bg-slate-800/90 hover:shadow transition-all"
                  >
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-sky-50 dark:bg-sky-900/40 text-sky-600 dark:text-sky-400 group-hover:bg-sky-100 dark:group-hover:bg-sky-900/70">
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{s.label}</p>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-500 dark:text-slate-400">{s.prompt}</p>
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
                  <div key={msg.id} className="flex flex-col items-end gap-1.5">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
                        {msg.attachments.map((att, idx) =>
                          att.kind === 'image' && att.previewDataUrl ? (
                            <img
                              key={idx}
                              src={att.previewDataUrl}
                              alt={att.name}
                              className="h-28 w-28 rounded-2xl border border-white/80 dark:border-slate-700 object-cover shadow-sm"
                            />
                          ) : (
                            <div
                              key={idx}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-200 shadow-sm"
                            >
                              {att.kind === 'audio' ? (
                                <Music className="h-3.5 w-3.5 text-sky-500" />
                              ) : att.kind === 'video' ? (
                                <Film className="h-3.5 w-3.5 text-violet-500" />
                              ) : (
                                <FileText className="h-3.5 w-3.5 text-slate-500" />
                              )}
                              <span className="max-w-[140px] truncate">{att.name}</span>
                              <span className="text-[10px] text-slate-400">{formatSize(att.sizeBytes)}</span>
                            </div>
                          ),
                        )}
                      </div>
                    )}
                    <div className="max-w-[85%] sm:max-w-[75%] rounded-3xl rounded-br-lg bg-slate-900 dark:bg-sky-600 px-4 py-2.5 text-[14.5px] leading-relaxed text-white shadow-sm whitespace-pre-wrap break-words">
                      {msg.content}
                    </div>
                  </div>
                );
              }

              const websites = msg.sources?.websites ?? [];
              const photos = msg.sources?.images ?? [];
              const queries = msg.sources?.searchQueries ?? [];
              const mediaItems = msg.media ?? [];
              const toolSteps = msg.toolSteps ?? [];

              return (
                <div key={msg.id} className="flex items-start gap-2.5 sm:gap-3">
                  <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-white dark:bg-slate-800 shadow-sm ring-1 ring-slate-200/80 dark:ring-slate-700">
                    <img src="/vanta-logo.png" alt="VANTA" className="h-7 w-7 object-cover" />
                  </div>
                  <div className="min-w-0 max-w-[88%] sm:max-w-[82%] space-y-2">
                    {/* Real JARVIS Tool Execution HUD Strip */}
                    {toolSteps.length > 0 && <ToolStepsBar steps={toolSteps} />}

                    {/* Related Photos Strip (Wikimedia / Wikipedia verified) */}
                    {photos.length > 0 && (
                      <div className="space-y-1">
                        <p className="flex items-center gap-1 px-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          <ImageIcon className="h-3 w-3" />
                          Related pictures
                        </p>
                        <div className="flex gap-2 overflow-x-auto pb-1">
                          {photos.map((photo, idx) => (
                            <a
                              key={idx}
                              href={photo.sourceUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="group relative h-28 w-36 shrink-0 overflow-hidden rounded-2xl border border-white/90 dark:border-slate-700 bg-slate-200/50 dark:bg-slate-800 shadow-sm"
                              title={`${photo.title} — ${photo.attribution}`}
                            >
                              <img
                                src={photo.imageUrl}
                                alt={photo.title}
                                loading="lazy"
                                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                              />
                              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/35 to-transparent px-2 py-1.5">
                                <p className="truncate text-[10px] font-medium text-white">{photo.title}</p>
                                <p className="truncate text-[9px] text-white/75">{photo.attribution}</p>
                              </div>
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Generated Images */}
                    {mediaItems.map((m, idx) => (
                      <div
                        key={idx}
                        className="overflow-hidden rounded-3xl border border-white/90 dark:border-slate-700 bg-white/90 dark:bg-slate-900 shadow-md"
                      >
                        <img
                          src={m.dataUrl}
                          alt={m.prompt}
                          className="max-h-[420px] w-full object-contain bg-slate-100/60 dark:bg-slate-950"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                          <span className="truncate max-w-[70%] font-medium">
                            Generated with {m.model}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              downloadDataUrl(
                                m.dataUrl,
                                `vanta-image-${idx + 1}.${m.mimeType.includes('jpeg') ? 'jpg' : 'png'}`,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-xl bg-slate-900 dark:bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 dark:hover:bg-sky-400"
                          >
                            <Download className="h-3 w-3" />
                            Download
                          </button>
                        </div>
                      </div>
                    ))}

                    <div className="rounded-3xl rounded-tl-lg border border-white/95 dark:border-slate-700/80 bg-white/88 dark:bg-slate-900/82 px-4 py-3 shadow-sm shadow-slate-900/5 dark:shadow-black/30 backdrop-blur-md">
                      <MarkdownText content={msg.content} />
                    </div>

                    {/* Websites Searched / Sources */}
                    {websites.length > 0 && (
                      <div className="space-y-1.5 rounded-2xl border border-slate-200/70 dark:border-slate-700/70 bg-white/70 dark:bg-slate-900/60 p-2.5 backdrop-blur-md">
                        <div className="flex flex-wrap items-center gap-1.5 px-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          <Globe className="h-3 w-3 text-sky-600 dark:text-sky-400" />
                          <span>Websites searched ({websites.length})</span>
                          {queries.slice(0, 2).map((q, qi) => (
                            <span
                              key={qi}
                              className="rounded-full bg-slate-100 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-normal text-slate-500 dark:text-slate-400"
                            >
                              “{q}”
                            </span>
                          ))}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {websites.map((site, si) => (
                            <a
                              key={si}
                              href={site.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-start justify-between gap-2 rounded-xl border border-slate-200/60 dark:border-slate-700/60 bg-white/85 dark:bg-slate-800/75 px-2.5 py-2 hover:border-sky-300 dark:hover:border-sky-600 transition-colors"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-[11.5px] font-semibold text-slate-800 dark:text-slate-100">
                                  {site.title}
                                </p>
                                <p className="truncate text-[10px] text-sky-700 dark:text-sky-400">{site.domain}</p>
                              </div>
                              <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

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
                      <button
                        type="button"
                        onClick={() => toggleReadAloud(msg.id, msg.content)}
                        className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-0.5 text-[11px] transition-colors ${
                          speakingMsgId === msg.id
                            ? 'bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300'
                            : 'text-slate-500 dark:text-slate-400 hover:bg-white/80 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200'
                        }`}
                        aria-label={speakingMsgId === msg.id ? 'Stop speaking' : 'Read reply aloud'}
                      >
                        {speakingMsgId === msg.id ? (
                          <Square className="h-2.5 w-2.5 fill-current" />
                        ) : (
                          <Volume2 className="h-3 w-3" />
                        )}
                        {speakingMsgId === msg.id ? 'Stop' : 'Listen'}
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
          {displayedError && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/95 dark:bg-rose-950/90 px-3.5 py-2 text-xs text-rose-800 dark:text-rose-200 shadow-sm"
            >
              <span className="inline-flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                {displayedError}
              </span>
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  onClearError();
                }}
                className="rounded-lg p-0.5 hover:bg-rose-100 dark:hover:bg-rose-900"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Mode / Pending Attachment Chips */}
          {(pendingAttachments.length > 0 || imageMode) && (
            <div className="flex flex-wrap items-center gap-2 px-2">
              {imageMode && (
                <div className="inline-flex items-center gap-1.5 rounded-full border border-fuchsia-300 dark:border-fuchsia-700 bg-fuchsia-50/95 dark:bg-fuchsia-950/70 px-3 py-1 text-[11px] font-semibold text-fuchsia-800 dark:text-fuchsia-200 shadow-sm">
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span>Create image mode</span>
                  <button
                    type="button"
                    onClick={() => setImageMode(false)}
                    className="ml-0.5 rounded-full p-0.5 hover:bg-fuchsia-200/70 dark:hover:bg-fuchsia-900"
                    aria-label="Exit image mode"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
              {pendingAttachments.map((att, idx) => (
                <div
                  key={`${att.name}-${idx}`}
                  className="relative flex items-center gap-2 rounded-2xl border border-white/90 dark:border-slate-700 bg-white/90 dark:bg-slate-800/90 p-1.5 pr-2.5 text-[11px] text-slate-700 dark:text-slate-200 shadow-sm"
                >
                  {att.previewDataUrl ? (
                    <img src={att.previewDataUrl} alt={att.name} className="h-9 w-9 rounded-xl object-cover" />
                  ) : (
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-sky-50 dark:bg-sky-900/50 text-sky-600 dark:text-sky-300">
                      {att.mimeType.startsWith('audio/') ? (
                        <Music className="h-4 w-4" />
                      ) : att.mimeType.startsWith('video/') ? (
                        <Film className="h-4 w-4" />
                      ) : (
                        <FileText className="h-4 w-4" />
                      )}
                    </div>
                  )}
                  <div className="max-w-[130px]">
                    <p className="truncate font-medium">{att.name}</p>
                    <p className="text-[10px] text-slate-400">{formatSize(att.sizeBytes)}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label={`Remove ${att.name}`}
                    className="rounded-full p-0.5 text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-700 hover:text-slate-800 dark:hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {plusOpen && (
            <div className="absolute bottom-full left-0 mb-2 w-64 rounded-2xl border border-white/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-2 shadow-xl shadow-slate-900/10 backdrop-blur-xl z-20">
              <button
                type="button"
                onClick={() => {
                  setPlusOpen(false);
                  fileInputRef.current?.click();
                }}
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Paperclip className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                <span>Attach media or file</span>
              </button>
              {onGenerateImage && (
                <button
                  type="button"
                  onClick={() => {
                    setPlusOpen(false);
                    setImageMode(true);
                    textareaRef.current?.focus();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ImageIcon className="h-3.5 w-3.5 text-fuchsia-600 dark:text-fuchsia-400" />
                  <span>Generate image</span>
                </button>
              )}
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
              <div className="max-h-44 overflow-y-auto space-y-0.5">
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
            className="flex items-end gap-1.5 rounded-[28px] border border-white/90 dark:border-slate-700/90 bg-white/88 dark:bg-slate-900/88 px-2 py-2 shadow-xl shadow-slate-900/8 dark:shadow-black/40 backdrop-blur-xl ring-1 ring-slate-200/60 dark:ring-slate-700/60 focus-within:ring-sky-400/80 transition-all"
          >
            <button
              type="button"
              onClick={() => setPlusOpen((v) => !v)}
              aria-label="More options"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-white transition-colors"
            >
              <Plus className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach media or file"
              title="Attach image, audio, video, or document"
              className="hidden sm:flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-white transition-colors"
            >
              <Paperclip className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={cycleWebSearch}
              aria-label={`Web search & photos: ${webSearchMode}`}
              title={`Websites & photos: ${webSearchMode === 'auto' ? 'Auto' : webSearchMode === 'on' ? 'Always On' : 'Off'} (click to toggle)`}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
                webSearchMode === 'on'
                  ? 'bg-sky-100 dark:bg-sky-900/60 text-sky-700 dark:text-sky-300'
                  : webSearchMode === 'off'
                    ? 'text-slate-300 dark:text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-sky-700 dark:hover:text-sky-300'
              }`}
            >
              <Globe className="h-4 w-4" />
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={
                imageMode
                  ? 'Describe the image you want to create…'
                  : activeAssistant.id === 'vanta'
                    ? 'Message VANTA...'
                    : `Message ${activeAssistant.name}...`
              }
              className="max-h-40 min-h-[36px] flex-1 resize-none bg-transparent py-1.5 text-[14.5px] leading-snug text-slate-900 dark:text-white placeholder:text-slate-400 outline-none"
            />

            <button
              type="button"
              onClick={() => setVoiceModalOpen(true)}
              aria-label="Open voice mode"
              title="Talk with VANTA by voice"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-600 dark:text-slate-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 hover:text-sky-700 dark:hover:text-sky-300 transition-colors"
            >
              <AudioLines className="h-4 w-4" />
            </button>

            <button
              type="submit"
              disabled={(!input.trim() && pendingAttachments.length === 0) || sending}
              aria-label={imageMode ? 'Generate image' : 'Send message'}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white shadow-sm disabled:bg-slate-300 dark:disabled:bg-slate-700 disabled:text-slate-500 transition-colors ${
                imageMode
                  ? 'bg-fuchsia-600 hover:bg-fuchsia-500'
                  : 'bg-slate-900 dark:bg-sky-500 hover:bg-slate-800 dark:hover:bg-sky-400'
              }`}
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

      <VoiceModeModal
        open={voiceModalOpen}
        onClose={() => setVoiceModalOpen(false)}
        onSendVoiceMessage={async (spokenText) => {
          return onSend(spokenText, {
            webSearch: webSearchMode === 'on' ? true : webSearchMode === 'off' ? false : 'auto',
          });
        }}
      />
    </div>
  );
};

