import React, { useState } from 'react';
import { X, KeyRound, CheckCircle2, AlertCircle, ExternalLink, Trash2, Loader2, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AIProviderStatus } from '../../shared/types';

export interface ProviderKeyMeta {
  providerId: 'gemini' | 'openai' | 'anthropic';
  hasVaultKey: boolean;
  keyVersion: string | null;
  updatedAt: string | null;
}

interface ApiKeyModalProps {
  open: boolean;
  onClose: () => void;
  providers: AIProviderStatus[];
  providerKeyMeta: ProviderKeyMeta[];
  masterKeyIsEphemeral: boolean;
  onUpdated: (providers: AIProviderStatus[], meta: ProviderKeyMeta[], selectedProvider?: 'gemini' | 'openai' | 'anthropic') => void;
}

const PROVIDER_TABS: Array<{
  id: 'gemini' | 'openai' | 'anthropic';
  name: string;
  badge?: string;
  placeholder: string;
  helpUrl: string;
  helpLabel: string;
  hint: string;
}> = [
  {
    id: 'gemini',
    name: 'Gemini',
    badge: 'Recommended',
    placeholder: 'Paste your Gemini API key (AIza...)',
    helpUrl: 'https://aistudio.google.com/apikey',
    helpLabel: 'Get a free Gemini key',
    hint: 'Fast, great for chat, writing, research, and coding. Free tier available from Google AI Studio.',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    placeholder: 'Paste your OpenAI API key (sk-...)',
    helpUrl: 'https://platform.openai.com/api-keys',
    helpLabel: 'Get an OpenAI key',
    hint: 'Use GPT-4o and GPT-4o mini for chat and coding.',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    placeholder: 'Paste your Anthropic API key (sk-ant-...)',
    helpUrl: 'https://console.anthropic.com/settings/keys',
    helpLabel: 'Get an Anthropic key',
    hint: 'Use Claude models where available in your region.',
  },
];

export const ApiKeyModal: React.FC<ApiKeyModalProps> = ({
  open,
  onClose,
  providers,
  providerKeyMeta,
  masterKeyIsEphemeral,
  onUpdated,
}) => {
  const [activeTab, setActiveTab] = useState<'gemini' | 'openai' | 'anthropic'>('gemini');
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  if (!open) return null;

  const tab = PROVIDER_TABS.find((t) => t.id === activeTab) ?? {
    id: 'gemini' as const,
    name: 'Gemini',
    badge: 'Recommended',
    placeholder: 'Paste your Gemini API key (AIza...)',
    helpUrl: 'https://aistudio.google.com/apikey',
    helpLabel: 'Get a free Gemini key',
    hint: 'Fast, great for chat, writing, research, and coding. Free tier available from Google AI Studio.',
  };
  const providerStatus = providers.find((p) => p.id === activeTab);
  const meta = providerKeyMeta.find((m) => m.providerId === activeTab);
  const isConnected = Boolean(providerStatus?.configured);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (trimmed.length < 12) {
      setFeedback({ type: 'err', text: 'Please paste a valid API key (at least 12 characters).' });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        keyVersion: string;
        providers: AIProviderStatus[];
        providerKeyMeta: ProviderKeyMeta[];
        verification: { status: string; latencyMs?: number; error?: string | null } | null;
      }>(`/ai/providers/${activeTab}/key`, {
        method: 'PUT',
        body: JSON.stringify({ apiKey: trimmed, verifyNow: activeTab === 'gemini' }),
      });
      setApiKey('');
      onUpdated(res.providers, res.providerKeyMeta, activeTab);
      if (activeTab === 'gemini' && res.verification) {
        if (res.verification.status === 'verified') {
          setFeedback({
            type: 'ok',
            text: `Gemini connected and verified (${res.verification.latencyMs ?? 0}ms). You're ready to chat!`,
          });
        } else {
          setFeedback({
            type: 'err',
            text: `Key saved encrypted, but Gemini returned an error: ${res.verification.error || 'Could not verify key.'}`,
          });
        }
      } else {
        setFeedback({
          type: 'ok',
          text: `${tab.name} key saved and encrypted. Ready to chat!`,
        });
      }
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{
        providers: AIProviderStatus[];
        providerKeyMeta: ProviderKeyMeta[];
      }>(`/ai/providers/${activeTab}/key`, { method: 'DELETE' });
      onUpdated(res.providers, res.providerKeyMeta);
      setFeedback({ type: 'ok', text: `${tab.name} key removed.` });
    } catch (err) {
      setFeedback({ type: 'err', text: (err as Error).message });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/30 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Connect AI Provider"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-white/80 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 p-6 shadow-2xl shadow-slate-900/10 backdrop-blur-xl space-y-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-sky-100 dark:bg-sky-900/50 text-sky-700 dark:text-sky-300">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">Connect your AI</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">Paste a key once and start chatting immediately.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Provider Tabs */}
        <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-slate-100 dark:bg-slate-800 p-1">
          {PROVIDER_TABS.map((t) => {
            const connected = Boolean(providers.find((p) => p.id === t.id)?.configured);
            const selected = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveTab(t.id);
                  setFeedback(null);
                  setApiKey('');
                }}
                className={`relative rounded-xl px-2.5 py-2 text-xs font-medium transition-all ${
                  selected
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'}`}
                  />
                  {t.name}
                </span>
              </button>
            );
          })}
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <label htmlFor="vanta-api-key-input" className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  {tab.name} API Key
                </label>
                {tab.badge && (
                  <span className="rounded-full bg-sky-100 dark:bg-sky-900/50 px-2 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                    {tab.badge}
                  </span>
                )}
              </div>
              <a
                href={tab.helpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline"
              >
                {tab.helpLabel}
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <input
              id="vanta-api-key-input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={isConnected ? 'Paste a new key to replace the saved one' : tab.placeholder}
              autoComplete="off"
              className="w-full rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/90 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:border-sky-400 focus:bg-white dark:focus:bg-slate-800 focus:ring-2 focus:ring-sky-100 dark:focus:ring-sky-900/50"
            />
            <p className="text-[11px] text-slate-500 dark:text-slate-400">{tab.hint}</p>
          </div>

          {isConnected && (
            <div className="flex items-center justify-between rounded-2xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/80 dark:bg-emerald-950/50 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-300">
              <span className="inline-flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                {meta?.hasVaultKey ? `Saved encrypted (${meta.keyVersion ?? 'k1'})` : 'Configured via server env'}
              </span>
              {meta?.hasVaultKey && (
                <button
                  type="button"
                  disabled={removing}
                  onClick={() => void handleRemove()}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/50 disabled:opacity-50"
                >
                  <Trash2 className="h-3 w-3" />
                  Remove
                </button>
              )}
            </div>
          )}

          {feedback && (
            <div
              role={feedback.type === 'err' ? 'alert' : 'status'}
              className={`flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
                feedback.type === 'ok'
                  ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300'
                  : 'border-rose-200 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/50 text-rose-800 dark:text-rose-300'
              }`}
            >
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          <div className="flex items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-2xl bg-slate-900 dark:bg-sky-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 dark:hover:bg-sky-400 disabled:opacity-50 transition-colors"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {saving ? 'Connecting…' : activeTab === 'gemini' ? 'Save & Connect' : 'Save Key'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-2xl border border-slate-200 dark:border-slate-700 px-4 py-2.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Done
            </button>
          </div>

          <div className="flex items-start gap-2 rounded-2xl bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
            <span>
              Encrypted server-side with AES-256-GCM and never exposed to the browser.
              {masterKeyIsEphemeral
                ? ' Note: On temporary free hosting, saved keys reset if the server restarts.'
                : ''}
            </span>
          </div>
        </form>
      </div>
    </div>
  );
};
