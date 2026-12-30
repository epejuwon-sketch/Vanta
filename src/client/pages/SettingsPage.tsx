import React, { useCallback, useEffect, useState } from 'react';
import { Save, KeyRound, ShieldCheck, Trash2, RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest } from '../lib/api';
import type { AIProviderId, AIProviderStatus, PublicUser } from '../../shared/types';

interface ProviderKeyMeta {
  providerId: 'gemini' | 'openai' | 'anthropic';
  hasVaultKey: boolean;
  keyVersion: string | null;
  updatedAt: string | null;
}

interface SettingsPayload {
  settings: {
    preferredProvider: AIProviderId;
    preferredModel: string;
    temperature: number;
    maxTokens: number;
    globalAutonomyLevel: 'manual' | 'assisted' | 'supervised_autonomous';
    voiceEnabled: boolean;
    notificationsEnabled: boolean;
    dailyAiCostCapUsd: number;
    reduceMotion: boolean;
  };
  providers: AIProviderStatus[];
  providerKeyMeta?: ProviderKeyMeta[];
  security: {
    masterKeyIsEphemeral: boolean;
    cookieSecure: boolean;
    postgresConfigured: boolean;
    supabaseConfigured: boolean;
  };
  user: PublicUser;
}

const KEY_PROVIDERS: Array<{
  id: 'gemini' | 'openai' | 'anthropic';
  title: string;
  placeholder: string;
  hint: string;
}> = [
  {
    id: 'gemini',
    title: 'Google Gemini API Key',
    placeholder: 'AIza… (stored encrypted server-side)',
    hint: 'Primary recommended provider. Powers VANTA planning and all 8 specialist agents.',
  },
  {
    id: 'openai',
    title: 'OpenAI API Key',
    placeholder: 'sk-… (optional fallback)',
    hint: 'Optional secondary provider for structured command planning.',
  },
  {
    id: 'anthropic',
    title: 'Anthropic API Key',
    placeholder: 'sk-ant-… (optional fallback)',
    hint: 'Optional secondary provider where legally and contractually available.',
  },
];

export const SettingsPage: React.FC<{ onReduceMotionChange: (v: boolean) => void }> = ({ onReduceMotionChange }) => {
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [provider, setProvider] = useState<AIProviderId>('local_rule_planner');
  const [model, setModel] = useState('deterministic-v1');
  const [temperature, setTemperature] = useState(0.2);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  // Encrypted credential inputs (cleared immediately after save; never echoed back by server)
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({ gemini: '', openai: '', anthropic: '' });
  const [busyProvider, setBusyProvider] = useState<string | null>(null);
  const [keyNotice, setKeyNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadSettings = useCallback(async () => {
    const res = await apiRequest<SettingsPayload>('/settings');
    setData(res);
    setProvider(res.settings.preferredProvider);
    setModel(res.settings.preferredModel);
    setTemperature(res.settings.temperature);
    setMaxTokens(res.settings.maxTokens);
    setReduceMotion(res.settings.reduceMotion);
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const canEditKeys = data ? data.user.role === 'owner' || data.user.role === 'adult_authorizer' || data.user.isAdultAuthorizer : false;

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(null);
    await apiRequest('/settings', {
      method: 'PATCH',
      body: JSON.stringify({
        preferredProvider: provider,
        preferredModel: model,
        temperature,
        maxTokens,
        reduceMotion,
      }),
    });
    onReduceMotionChange(reduceMotion);
    setSaved('Settings saved.');
  };

  const saveApiKey = async (id: 'gemini' | 'openai' | 'anthropic') => {
    const apiKey = (keyInputs[id] ?? '').trim();
    if (apiKey.length < 12) {
      setKeyNotice({ type: 'err', text: 'Enter a valid API key (at least 12 characters).' });
      return;
    }
    setBusyProvider(id);
    setKeyNotice(null);
    try {
      const res = await apiRequest<{
        keyVersion: string;
        providers: AIProviderStatus[];
        providerKeyMeta: ProviderKeyMeta[];
        verification: { status: string; latencyMs?: number; error?: string | null } | null;
      }>(`/ai/providers/${id}/key`, {
        method: 'PUT',
        body: JSON.stringify({ apiKey, verifyNow: id === 'gemini' }),
      });
      setKeyInputs((prev) => ({ ...prev, [id]: '' }));
      setData((prev) =>
        prev ? { ...prev, providers: res.providers, providerKeyMeta: res.providerKeyMeta } : prev,
      );
      if (id === 'gemini' && res.verification) {
        if (res.verification.status === 'verified') {
          setKeyNotice({
            type: 'ok',
            text: `Gemini key encrypted (version ${res.keyVersion}) and live-verified in ${res.verification.latencyMs ?? 0}ms.`,
          });
          setProvider('gemini');
        } else {
          setKeyNotice({
            type: 'err',
            text: `Key encrypted and saved, but live verification failed: ${res.verification.error ?? 'check key permissions'}.`,
          });
        }
      } else {
        setKeyNotice({ type: 'ok', text: `${id.toUpperCase()} key encrypted and stored (version ${res.keyVersion}).` });
      }
    } catch (err) {
      setKeyNotice({ type: 'err', text: (err as Error).message });
    } finally {
      setBusyProvider(null);
    }
  };

  const verifyProvider = async (id: 'gemini' | 'openai' | 'anthropic') => {
    setBusyProvider(`verify:${id}`);
    setKeyNotice(null);
    try {
      const res = await apiRequest<{ verification: { status: string; latencyMs: number; error: string | null } }>(
        `/ai/providers/${id}/verify`,
        { method: 'POST', body: JSON.stringify({ mode: 'metadata_health_check' }) },
      );
      await loadSettings();
      if (res.verification.status === 'verified') {
        setKeyNotice({ type: 'ok', text: `${id.toUpperCase()} verified live (${res.verification.latencyMs}ms).` });
      } else {
        setKeyNotice({ type: 'err', text: `${id.toUpperCase()} verification: ${res.verification.error ?? res.verification.status}` });
      }
    } catch (err) {
      setKeyNotice({ type: 'err', text: (err as Error).message });
    } finally {
      setBusyProvider(null);
    }
  };

  const removeApiKey = async (id: 'gemini' | 'openai' | 'anthropic') => {
    setBusyProvider(`del:${id}`);
    setKeyNotice(null);
    try {
      const res = await apiRequest<{ providers: AIProviderStatus[]; providerKeyMeta: ProviderKeyMeta[] }>(
        `/ai/providers/${id}/key`,
        { method: 'DELETE' },
      );
      setData((prev) =>
        prev ? { ...prev, providers: res.providers, providerKeyMeta: res.providerKeyMeta } : prev,
      );
      setKeyNotice({ type: 'ok', text: `${id.toUpperCase()} key wiped from encrypted vault.` });
    } catch (err) {
      setKeyNotice({ type: 'err', text: (err as Error).message });
    } finally {
      setBusyProvider(null);
    }
  };

  if (!data) {
    return <div className="glass-panel rounded-2xl p-8 text-sm text-slate-500">Loading settings…</div>;
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Settings &amp; AI Credentials</h1>
        <p className="text-sm text-slate-600">
          Connect your Google Gemini API key securely, configure model routing, and review security posture.
        </p>
      </header>

      {/* Encrypted AI Provider Credentials (Gemini Front & Center) */}
      <section className="glass-panel rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-sky-600" />
              AI Provider Credentials (AES-256-GCM Encrypted Vault)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Keys are encrypted on the server, never returned to the browser, never stored in browser storage, and never placed in AI memory.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50/90 border border-emerald-200/80 px-2.5 py-1 text-[11px] font-medium text-emerald-700">
            <ShieldCheck className="h-3.5 w-3.5" /> Server-side only
          </span>
        </div>

        {keyNotice && (
          <div
            role="status"
            className={`flex items-start gap-2 rounded-2xl px-3.5 py-2.5 text-xs border ${
              keyNotice.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50/90 text-emerald-800'
                : 'border-rose-200 bg-rose-50/90 text-rose-800'
            }`}
          >
            {keyNotice.type === 'ok' ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <span>{keyNotice.text}</span>
          </div>
        )}

        <div className="space-y-3">
          {KEY_PROVIDERS.map((kp) => {
            const status = data.providers.find((p) => p.id === kp.id);
            const meta = data.providerKeyMeta?.find((m) => m.providerId === kp.id);
            const isGemini = kp.id === 'gemini';
            return (
              <div
                key={kp.id}
                className={`rounded-2xl p-4 space-y-3 border ${
                  isGemini ? 'bg-white/75 border-sky-200/80 shadow-sm' : 'glass-card-subtle'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-slate-900 flex items-center gap-2">
                      {kp.title}
                      {isGemini && (
                        <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-medium text-sky-800">
                          Recommended
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">{kp.hint}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {meta?.hasVaultKey && (
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-mono-tech text-slate-600">
                        vault:{meta.keyVersion ?? 'k1'}
                      </span>
                    )}
                    <StatusBadge status={status?.capabilityStatus ?? 'awaiting_configuration'} />
                  </div>
                </div>

                {canEditKeys ? (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={keyInputs[kp.id] ?? ''}
                      onChange={(e) => setKeyInputs((prev) => ({ ...prev, [kp.id]: e.target.value }))}
                      placeholder={status?.configured ? 'Configured — paste new key to replace' : kp.placeholder}
                      aria-label={kp.title}
                      className="flex-1 rounded-xl border border-slate-200 bg-white/90 px-3 py-2 text-xs font-mono-tech text-slate-900"
                    />
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={busyProvider === kp.id || (keyInputs[kp.id] ?? '').trim().length < 12}
                        onClick={() => void saveApiKey(kp.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-45 transition-colors"
                      >
                        <Save className="h-3.5 w-3.5" />
                        {busyProvider === kp.id ? 'Saving…' : isGemini ? 'Save & Verify' : 'Save Key'}
                      </button>
                      {status?.configured && (
                        <button
                          type="button"
                          disabled={busyProvider === `verify:${kp.id}`}
                          onClick={() => void verifyProvider(kp.id)}
                          className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-sky-50"
                          title="Verify key live"
                        >
                          <RefreshCw className={`h-3.5 w-3.5 ${busyProvider === `verify:${kp.id}` ? 'animate-spin' : ''}`} />
                          Verify
                        </button>
                      )}
                      {meta?.hasVaultKey && (
                        <button
                          type="button"
                          disabled={busyProvider === `del:${kp.id}`}
                          onClick={() => void removeApiKey(kp.id)}
                          className="inline-flex items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-700 hover:bg-rose-100"
                          title="Remove key from vault"
                          aria-label={`Remove ${kp.title}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-[11px] text-amber-800 bg-amber-50/70 rounded-xl px-3 py-2">
                    Only an Owner or Authorised Adult account can add, rotate, or remove AI provider credentials.
                  </p>
                )}

                {status?.lastError && (
                  <p className="text-[11px] text-slate-500">
                    Status detail: <span className="text-slate-700">{status.lastError}</span>
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="glass-panel rounded-3xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-800">AI Providers Status</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.providers.map((p) => (
            <div key={p.id} className="glass-card-subtle rounded-xl p-3.5 text-xs space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-800">{p.label}</span>
                <StatusBadge status={p.capabilityStatus} />
              </div>
              <p className="text-slate-500">{p.note}</p>
              <p className="font-mono-tech text-[11px] text-slate-400">Default model: {p.selectedModel}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="glass-panel rounded-3xl p-5">
        <form onSubmit={saveSettings} className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">Preferred AI Provider</span>
              <select
                value={provider}
                onChange={(e) => {
                  const next = e.target.value as AIProviderId;
                  setProvider(next);
                  const found = data.providers.find((x) => x.id === next);
                  if (found) setModel(found.selectedModel);
                }}
                className="w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2"
              >
                {data.providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} ({p.configured ? 'Configured' : 'Awaiting key'})
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">Model</span>
              <input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2 font-mono-tech"
              />
            </label>

            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">Temperature ({temperature})</span>
              <input
                type="range"
                min="0"
                max="1.5"
                step="0.1"
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="w-full"
              />
            </label>

            <label className="space-y-1 block">
              <span className="font-medium text-slate-700">Max Tokens</span>
              <input
                type="number"
                min="128"
                max="8192"
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value))}
                className="w-full rounded-xl border border-slate-200 bg-white/80 px-3 py-2"
              />
            </label>
          </div>

          <label className="inline-flex items-center gap-2 text-slate-700">
            <input type="checkbox" checked={reduceMotion} onChange={(e) => setReduceMotion(e.target.checked)} />
            Reduce orb &amp; interface motion
          </label>

          <div className="flex items-center gap-3">
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-700"
            >
              <Save className="h-3.5 w-3.5" /> Save Settings
            </button>
            {saved && <span className="text-emerald-700 font-medium">{saved}</span>}
          </div>
        </form>
      </section>

      <section className="glass-panel rounded-3xl p-5 space-y-2 text-xs text-slate-600">
        <h2 className="text-sm font-semibold text-slate-800">Environment Security Posture</h2>
        <p>
          Account: <strong className="text-slate-800">{data.user.displayName}</strong> ({data.user.email}) · Role:{' '}
          <span className="font-mono-tech">{data.user.role}</span>
        </p>
        <p>
          Vault Master Key:{' '}
          <strong className={data.security.masterKeyIsEphemeral ? 'text-amber-700' : 'text-emerald-700'}>
            {data.security.masterKeyIsEphemeral
              ? 'Ephemeral dev key (set VANTA_MASTER_KEY in production for persistent decryption across restarts)'
              : 'Configured via environment'}
          </strong>
        </p>
        <p>
          PostgreSQL / Supabase target:{' '}
          <strong className="text-slate-800">
            {data.security.postgresConfigured ? 'DATABASE_URL detected' : 'Awaiting configuration (SQLite active)'}
          </strong>
        </p>
      </section>
    </div>
  );
};
