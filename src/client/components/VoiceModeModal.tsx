import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Square, Volume2, VolumeX, X, Send, Repeat, Zap } from 'lucide-react';
import { VantaOrb } from './VantaOrb';

interface SpeechRecInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: (e: {
    resultIndex: number;
    results: ArrayLike<{ isFinal?: boolean; 0?: { transcript: string } }>;
  }) => void;
  onend: () => void;
  onerror: (e: { error?: string }) => void;
  start: () => void;
  stop: () => void;
}

export interface VoiceToolStepSummary {
  id: string;
  label: string;
  status: 'completed' | 'blocked' | 'error';
}

interface VoiceModeModalProps {
  open: boolean;
  onClose: () => void;
  onSendVoiceMessage: (
    text: string,
  ) => Promise<{ reply?: string; error?: string; toolSteps?: VoiceToolStepSummary[] }>;
}

export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```file:[^\n]+\n[\s\S]*?```/g, 'I have created a downloadable file for you in the chat.')
    .replace(/```[\s\S]*?```/g, 'Code block shown in chat.')
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, '$1')
    .replace(/[*_~`>#]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 900);
}

function playAuroraChime(kind: 'open' | 'sent' | 'reply'): void {
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = kind === 'open' ? [523.25, 659.25] : kind === 'sent' ? [440, 587.33] : [659.25, 783.99];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.06);
      gain.gain.setValueAtTime(0.001, now + idx * 0.06);
      gain.gain.exponentialRampToValueAtTime(0.045, now + idx * 0.06 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.06 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.06);
      osc.stop(now + idx * 0.06 + 0.26);
    });
    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 500);
  } catch {
    // Audio chime unsupported or blocked by autoplay policy
  }
}

function pickJarvisVoice(): SpeechSynthesisVoice | null {
  try {
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return null;
    const preferred = [
      /google uk english male/i,
      /\bdaniel\b/i,
      /\barthur\b/i,
      /\boliver\b/i,
      /en-gb/i,
      /en_gb/i,
      /\ben-us\b/i,
    ];
    for (const pattern of preferred) {
      const found = voices.find((v) => pattern.test(v.name) || pattern.test(v.lang));
      if (found) return found;
    }
    return voices.find((v) => v.lang.startsWith('en')) ?? null;
  } catch {
    return null;
  }
}

export const VoiceModeModal: React.FC<VoiceModeModalProps> = ({ open, onClose, onSendVoiceMessage }) => {
  const [phase, setPhase] = useState<'idle' | 'listening' | 'thinking' | 'speaking' | 'error'>('idle');
  const [transcript, setTranscript] = useState('');
  const [replyText, setReplyText] = useState('');
  const [lastToolSteps, setLastToolSteps] = useState<VoiceToolStepSummary[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [handsFree, setHandsFree] = useState(true);
  const [level, setLevel] = useState(0); // 0..1 live voice vibration amplitude

  const recognitionRef = useRef<SpeechRecInstance | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const speakTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const transcriptRef = useRef('');
  const activeRef = useRef(false);
  const mutedRef = useRef(muted);
  const handsFreeRef = useRef(handsFree);
  const openRef = useRef(open);
  const onSendRef = useRef(onSendVoiceMessage);
  mutedRef.current = muted;
  handsFreeRef.current = handsFree;
  openRef.current = open;
  onSendRef.current = onSendVoiceMessage;

  const stopAudioMeter = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (speakTimerRef.current !== null) {
      window.clearInterval(speakTimerRef.current);
      speakTimerRef.current = null;
    }
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setLevel(0);
  }, []);

  const stopAll = useCallback(() => {
    activeRef.current = false;
    try {
      recognitionRef.current?.stop();
    } catch {
      // ignore
    }
    recognitionRef.current = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    stopAudioMeter();
  }, [stopAudioMeter]);

  const startListeningRef = useRef<() => Promise<void>>(async () => {});

  const speakReply = useCallback((rawReply: string) => {
    const clean = stripMarkdownForSpeech(rawReply);
    setReplyText(clean);
    const maybeResumeHandsFree = () => {
      if (openRef.current && handsFreeRef.current) {
        restartTimerRef.current = window.setTimeout(() => {
          if (openRef.current && handsFreeRef.current) {
            void startListeningRef.current();
          }
        }, 550);
      } else {
        setPhase('idle');
      }
    };

    if (mutedRef.current || typeof window === 'undefined' || !('speechSynthesis' in window) || !clean) {
      setPhase('idle');
      return;
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    const jarvisVoice = pickJarvisVoice();
    if (jarvisVoice) {
      utter.voice = jarvisVoice;
      utter.lang = jarvisVoice.lang;
    }
    utter.rate = 1.03;
    utter.pitch = 0.96;
    setPhase('speaking');
    playAuroraChime('reply');
    try {
      navigator.vibrate?.(16);
    } catch {
      // unsupported
    }

    let tick = 0;
    speakTimerRef.current = window.setInterval(() => {
      tick += 0.4;
      setLevel(0.28 + Math.abs(Math.sin(tick)) * 0.44);
    }, 65);

    utter.onend = () => {
      if (speakTimerRef.current !== null) {
        window.clearInterval(speakTimerRef.current);
        speakTimerRef.current = null;
      }
      setLevel(0);
      maybeResumeHandsFree();
    };
    utter.onerror = () => {
      if (speakTimerRef.current !== null) {
        window.clearInterval(speakTimerRef.current);
        speakTimerRef.current = null;
      }
      setLevel(0);
      setPhase('idle');
    };
    window.speechSynthesis.speak(utter);
  }, []);

  const sendTranscript = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) {
        setPhase('idle');
        return;
      }
      stopAudioMeter();
      try {
        recognitionRef.current?.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
      setPhase('thinking');
      setLastToolSteps([]);
      setErrorMsg(null);
      playAuroraChime('sent');
      try {
        const res = await onSendRef.current(clean);
        if (res.toolSteps?.length) setLastToolSteps(res.toolSteps);
        if (res.error) {
          setErrorMsg(res.error);
          setPhase('error');
          return;
        }
        if (res.reply) {
          speakReply(res.reply);
        } else {
          setPhase('idle');
        }
      } catch (err) {
        setErrorMsg((err as Error).message || 'Could not send voice message.');
        setPhase('error');
      }
    },
    [speakReply, stopAudioMeter],
  );

  const startListening = useCallback(async () => {
    setErrorMsg(null);
    setTranscript('');
    transcriptRef.current = '';
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    stopAudioMeter();
    activeRef.current = true;
    setPhase('listening');
    playAuroraChime('open');
    try {
      navigator.vibrate?.(20);
    } catch {
      // unsupported
    }

    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (!activeRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const AudioCtx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioCtxRef.current = ctx;
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          const source = ctx.createMediaStreamSource(stream);
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!activeRef.current) return;
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) {
              const v = ((data[i] ?? 128) - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / data.length);
            const normalized = Math.min(1, rms * 5.2);
            setLevel((prev) => prev * 0.45 + normalized * 0.55);
            rafRef.current = requestAnimationFrame(tick);
          };
          rafRef.current = requestAnimationFrame(tick);
        }
      }
    } catch {
      // Mic permission denied or unavailable; SpeechRecognition fallback handles error cleanly
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    const SpeechRec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setErrorMsg(
        'Voice transcription is not supported in this browser. Try Chrome, Safari, or Edge, or type in chat.',
      );
      setPhase('error');
      stopAudioMeter();
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = navigator.language || 'en-GB';
      rec.continuous = false;
      rec.interimResults = true;
      rec.onresult = (e) => {
        let full = '';
        for (let i = 0; i < e.results.length; i++) {
          const t = e.results[i]?.[0]?.transcript ?? '';
          full += t;
        }
        transcriptRef.current = full.trim();
        setTranscript(transcriptRef.current);
      };
      rec.onerror = (ev) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setErrorMsg('Please allow microphone access so VANTA can hear you.');
          setPhase('error');
          stopAudioMeter();
        }
      };
      rec.onend = () => {
        if (!activeRef.current) return;
        const captured = transcriptRef.current.trim();
        if (captured) {
          void sendTranscript(captured);
        } else {
          stopAudioMeter();
          setPhase('idle');
        }
      };
      recognitionRef.current = rec;
      rec.start();
    } catch {
      setErrorMsg('Could not start microphone listening.');
      setPhase('error');
      stopAudioMeter();
    }
  }, [sendTranscript, stopAudioMeter]);

  startListeningRef.current = startListening;

  useEffect(() => {
    if (open) {
      void startListening();
    } else {
      stopAll();
      setTranscript('');
      setReplyText('');
      setLastToolSteps([]);
      setErrorMsg(null);
      setPhase('idle');
    }
    return () => {
      stopAll();
    };
  }, [open, startListening, stopAll]);

  if (!open) return null;

  const orbScale = 1 + level * 0.26;
  const ringOpacity = Math.min(0.92, 0.25 + level * 0.75);
  const ringScale = 1.05 + level * 0.45;

  const statusText =
    phase === 'listening'
      ? level > 0.14
        ? 'Receiving voice…'
        : 'Listening — speak now'
      : phase === 'thinking'
        ? 'Executing & thinking…'
        : phase === 'speaking'
          ? 'VANTA is responding…'
          : phase === 'error'
            ? 'Voice paused'
            : 'Tap mic to speak';

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-slate-50/94 dark:bg-slate-950/96 p-6 backdrop-blur-2xl"
      role="dialog"
      aria-modal="true"
      aria-label="VANTA Voice Mode"
    >
      {/* Top HUD Bar */}
      <div className="flex w-full max-w-2xl items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 rounded-full border border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 px-3.5 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 shadow-sm">
          <span
            className={`h-2 w-2 rounded-full ${
              phase === 'listening'
                ? 'bg-emerald-500 animate-pulse'
                : phase === 'speaking'
                  ? 'bg-sky-500 animate-pulse'
                  : phase === 'thinking'
                    ? 'bg-violet-500 animate-pulse'
                    : 'bg-slate-400'
            }`}
          />
          VANTA Live Voice
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setHandsFree((h) => !h)}
            title="Hands-free continuous conversation"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-semibold transition-colors ${
              handsFree
                ? 'border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300'
                : 'border-slate-200 dark:border-slate-700 bg-white/80 dark:bg-slate-900 text-slate-500 dark:text-slate-400'
            }`}
          >
            <Repeat className="h-3 w-3" />
            Hands-free {handsFree ? 'On' : 'Off'}
          </button>

          <button
            type="button"
            onClick={() => {
              stopAll();
              onClose();
            }}
            aria-label="Close voice mode"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-200 dark:border-slate-700 bg-white/85 dark:bg-slate-900 text-slate-700 dark:text-slate-200 shadow-sm hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Vibrating Living Orb Center Stage */}
      <div className="flex flex-col items-center justify-center gap-7 text-center">
        <div className="relative flex items-center justify-center">
          <div
            className="pointer-events-none absolute h-64 w-64 sm:h-72 sm:w-72 rounded-full border-2 border-sky-400/60 dark:border-sky-300/60 transition-transform duration-75"
            style={{
              transform: `scale(${ringScale})`,
              opacity: phase === 'listening' || phase === 'speaking' ? ringOpacity : 0,
            }}
          />
          <div
            className="pointer-events-none absolute h-64 w-64 sm:h-72 sm:w-72 rounded-full bg-gradient-to-tr from-sky-300/30 via-fuchsia-300/25 to-cyan-200/30 blur-2xl transition-transform duration-75"
            style={{
              transform: `scale(${1 + level * 0.55})`,
              opacity: phase === 'listening' || phase === 'speaking' ? Math.min(0.9, 0.2 + level) : 0.2,
            }}
          />

          <div
            className="transition-transform duration-75 will-change-transform"
            style={{ transform: `scale(${orbScale})` }}
          >
            <VantaOrb
              state={phase === 'thinking' ? 'busy' : 'operational'}
              listening={phase === 'listening' || phase === 'speaking'}
              showStatusPill={false}
            />
          </div>
        </div>

        {/* Live Voice Equalizer Bars */}
        <div className="flex h-8 items-center justify-center gap-1.5" aria-hidden="true">
          {[0.45, 0.8, 1.0, 0.85, 0.55, 0.9, 0.65, 0.45].map((weight, idx) => {
            const active = phase === 'listening' || phase === 'speaking';
            const barH = active ? Math.max(6, Math.round(6 + level * 26 * weight)) : 6;
            return (
              <span
                key={idx}
                className={`w-1.5 rounded-full transition-all duration-75 ${
                  phase === 'speaking'
                    ? 'bg-sky-500 dark:bg-sky-400'
                    : phase === 'listening'
                      ? 'bg-emerald-500 dark:bg-emerald-400'
                      : 'bg-slate-300 dark:bg-slate-700'
                }`}
                style={{ height: `${barH}px` }}
              />
            );
          })}
        </div>

        <div className="max-w-lg space-y-2.5 px-4">
          <p className="text-sm font-semibold tracking-wide text-slate-800 dark:text-white">{statusText}</p>
          {lastToolSteps.length > 0 && phase !== 'listening' && (
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {lastToolSteps.map((s) => (
                <span
                  key={s.id}
                  className="inline-flex items-center gap-1 rounded-full border border-sky-200 dark:border-sky-800 bg-sky-50/90 dark:bg-sky-950/60 px-2.5 py-0.5 text-[10.5px] font-medium text-sky-700 dark:text-sky-300"
                >
                  <Zap className="h-2.5 w-2.5" />
                  {s.label}
                </span>
              ))}
            </div>
          )}
          {transcript && (
            <p className="text-base text-slate-900 dark:text-sky-100 leading-relaxed">“{transcript}”</p>
          )}
          {replyText && phase !== 'listening' && (
            <p className="line-clamp-4 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{replyText}</p>
          )}
          {errorMsg && (
            <p className="rounded-2xl border border-rose-200 dark:border-rose-900 bg-rose-50/90 dark:bg-rose-950/70 px-4 py-2 text-xs text-rose-700 dark:text-rose-200">
              {errorMsg}
            </p>
          )}
        </div>
      </div>

      {/* Bottom Controls */}
      <div className="flex items-center gap-4 pb-6">
        <button
          type="button"
          onClick={() => {
            setMuted((m) => {
              const next = !m;
              if (next && 'speechSynthesis' in window) window.speechSynthesis.cancel();
              return next;
            });
          }}
          aria-label={muted ? 'Unmute voice reply' : 'Mute voice reply'}
          className={`flex h-12 w-12 items-center justify-center rounded-full border shadow-sm transition-colors ${
            muted
              ? 'border-amber-300 bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
              : 'border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
        </button>

        {phase === 'listening' ? (
          <button
            type="button"
            onClick={() => {
              if (transcriptRef.current.trim()) {
                void sendTranscript(transcriptRef.current);
              } else {
                stopAll();
                setPhase('idle');
              }
            }}
            aria-label={transcript.trim() ? 'Send spoken message' : 'Stop listening'}
            className="flex h-16 w-16 items-center justify-center rounded-full bg-slate-900 dark:bg-sky-500 text-white shadow-xl hover:scale-105 transition-transform"
          >
            {transcript.trim() ? <Send className="h-6 w-6" /> : <Square className="h-6 w-6" />}
          </button>
        ) : phase === 'speaking' ? (
          <button
            type="button"
            onClick={() => {
              if ('speechSynthesis' in window) window.speechSynthesis.cancel();
              stopAudioMeter();
              void startListening();
            }}
            aria-label="Interrupt and speak"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-sky-600 text-white shadow-xl hover:scale-105 transition-transform"
          >
            <Mic className="h-6 w-6" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void startListening()}
            disabled={phase === 'thinking'}
            aria-label="Start speaking"
            className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-600 text-white shadow-xl hover:bg-emerald-500 disabled:bg-slate-400 hover:scale-105 transition-all"
          >
            {phase === 'thinking' ? <MicOff className="h-6 w-6 opacity-70" /> : <Mic className="h-6 w-6" />}
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            stopAll();
            onClose();
          }}
          aria-label="End voice chat"
          className="flex h-12 w-12 items-center justify-center rounded-full border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/60 text-rose-600 dark:text-rose-300 shadow-sm hover:bg-rose-100 dark:hover:bg-rose-900/60 transition-colors"
        >
          <X className="h-5 w-5" />
        </button>
      </div>
    </div>
  );
};
