import React, { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest } from '../lib/api';
import type { AIProviderId, AIProviderStatus, PublicUser } from '../../shared/types';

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
  security: {
    masterKeyIsEphemeral: boolean;
    cookieSecure: boolean;
    postgresConfigured: boolean;
    supabaseConfigured: boolean;
  };
  user: PublicUser;
}

export const SettingsPage: React.FC<{ onReduceMotionChange: (v: boolean) => void }> = ({ onReduceMotionChange }) => {
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [provider, setProvider] = useState<AIProviderId>('local_rule_planner');
  const [model, setModel] = useState('deterministic-v1');
  const [temperature, setTemperature] = useState(0.2);
  const [maxTokens, setMaxTokens] = useState(2048);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<SettingsPayload>('/settings').then((res) => {
      setData(res);
      setProvider(res.settings.preferredProvider);
      setModel(res.settings.preferredModel);
      setTemperature(res.settings.temperature);
      setMaxTokens(res.settings.maxTokens);
      setReduceMotion(res.settings.reduceMotion);
    });
  }, []);

  const save = async (e: React.FormEvent) => {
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

  if (!data) {
    return <div className="glass-panel rounded-2xl p-8 text-sm text-slate-500">Loading settings…</div>;
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Settings</h1>
        <p className="text-sm text-slate-500">Model-agnostic AI routing, preferences, security posture, and accessibility.</p>
      </header>

      <section className="glass-panel rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-800">AI Providers Status (Server-Side Only)</h2>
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

      <section className="glass-panel rounded-2xl p-5">
        <form onSubmit={save} className="space-y-4 text-xs">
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
            <button type="submit" className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 font-semibold text-white hover:bg-sky-700">
              <Save className="h-3.5 w-3.5" /> Save Settings
            </button>
            {saved && <span className="text-emerald-700 font-medium">{saved}</span>}
          </div>
        </form>
      </section>

      <section className="glass-panel rounded-2xl p-5 space-y-2 text-xs text-slate-600">
        <h2 className="text-sm font-semibold text-slate-800">Environment Security Posture</h2>
        <p>Account: <strong className="text-slate-800">{data.user.displayName}</strong> ({data.user.email}) · Role: <span className="font-mono-tech">{data.user.role}</span></p>
        <p>Vault Master Key: <strong className={data.security.masterKeyIsEphemeral ? 'text-amber-700' : 'text-emerald-700'}>{data.security.masterKeyIsEphemeral ? 'Local dev key (set VANTA_MASTER_KEY in production)' : 'Configured via environment'}</strong></p>
        <p>PostgreSQL / Supabase target: <strong className="text-slate-800">{data.security.postgresConfigured ? 'DATABASE_URL detected' : 'Awaiting configuration (SQLite active locally)'}</strong></p>
      </section>
    </div>
  );
};
