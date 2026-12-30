import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Database,
  FolderSearch,
  Link2,
  Lock,
  Power,
  ShieldAlert,
  Sparkles,
  Unplug,
  X,
  Zap,
} from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatDateTime } from '../lib/api';
import type { AIProviderStatus, DatabaseDiagnostics, IntegrationRecord } from '../../shared/types';

type FilterKey =
  | 'all'
  | 'healthy'
  | 'unhealthy'
  | 'awaiting_configuration'
  | 'awaiting_authorisation'
  | 'disabled'
  | 'unverified';

interface IntegrationDiagnosticsPayload {
  integration: IntegrationRecord;
  registry: {
    authMode: string;
    requiresAdultAccount: boolean;
    reconnectGuidance: string;
    truthfulCapabilityNote: string;
    verifiedReadOnlyProbeAvailable: boolean;
  } | null;
  envPresence: {
    required: string[];
    present: string[];
    missing: string[];
    allEnvPresent: boolean;
  };
  probeHistory: Array<{
    id: string;
    status: string;
    http_status: number | null;
    latency_ms: number;
    error_summary: string | null;
    checked_at: string;
  }>;
  recentAuditEvents: Array<{
    id: string;
    action: string;
    outcome: string;
    actor_id: string;
    created_at: string;
  }>;
}

const FILTERS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'healthy', label: 'Healthy' },
  { key: 'unhealthy', label: 'Unhealthy' },
  { key: 'awaiting_configuration', label: 'Awaiting configuration' },
  { key: 'awaiting_authorisation', label: 'Awaiting authorisation' },
  { key: 'disabled', label: 'Disabled' },
  { key: 'unverified', label: 'Unverified' },
];

function matchesFilter(intg: IntegrationRecord, filter: FilterKey): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'healthy':
      return !intg.disabled && intg.healthStatus === 'healthy';
    case 'unhealthy':
      return !intg.disabled && (intg.healthStatus === 'degraded' || intg.healthStatus === 'unavailable' || intg.connectionStatus === 'error');
    case 'awaiting_configuration':
      return !intg.disabled && (!intg.credentialConfigured && intg.capabilityStatus === 'awaiting_configuration');
    case 'awaiting_authorisation':
      return !intg.disabled && (intg.authStatus === 'expired' || intg.authStatus === 'unauthenticated' || (intg.requiresOAuth && !intg.hasStoredSecret));
    case 'disabled':
      return Boolean(intg.disabled);
    case 'unverified':
      return !intg.disabled && !intg.verified;
  }
}

export const IntegrationsPage: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [integrations, setIntegrations] = useState<IntegrationRecord[]>([]);
  const [providers, setProviders] = useState<AIProviderStatus[]>([]);
  const [dbDiag, setDbDiag] = useState<DatabaseDiagnostics | null>(null);
  const [readiness, setReadiness] = useState<{
    report: {
      environment: string;
      stagingReady: boolean;
      summary: Record<string, number>;
    };
    ciStatus: {
      status: string;
      buildVerificationStatus: string;
      repository: string | null;
      latestRun: { name: string; status: string; conclusion: string | null; branch: string; updatedAt: string } | null;
      lastSuccessfulRun: { name: string; updatedAt: string } | null;
      lastFailedRun: { name: string; updatedAt: string } | null;
      note: string;
    };
  } | null>(null);
  const [filter, setFilter] = useState<FilterKey>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [diag, setDiag] = useState<IntegrationDiagnosticsPayload | null>(null);
  const [tokenValue, setTokenValue] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [repoInfo, setRepoInfo] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [quickSecret, setQuickSecret] = useState('');
  const [quickTarget, setQuickTarget] = useState('auto');
  const [showOAuthSetup, setShowOAuthSetup] = useState(false);
  const [quickStatus, setQuickStatus] = useState<{
    googleBundleConfigured: boolean;
    googleServices: string[];
    githubConfigured: boolean;
    metaConfigured: boolean;
    missingEnv: { google: string[]; github: string[]; meta: string[] };
    persistence?: {
      enabled: boolean;
      backend: 'firestore' | 'none';
      projectId: string | null;
      databaseId: string | null;
      lastHydratedAt: string | null;
      lastHydratedCount: number;
      lastSyncAt: string | null;
      lastError: string | null;
    };
  } | null>(null);

  const load = async () => {
    setErrorMsg(null);
    const intgRes = await apiRequest<{ integrations: IntegrationRecord[] }>('/integrations');
    setIntegrations(intgRes.integrations);
    try {
      const qs = await apiRequest<NonNullable<typeof quickStatus>>('/integrations/quick-connect/status');
      setQuickStatus(qs);
    } catch {
      setQuickStatus(null);
    }
    try {
      const settingsRes = await apiRequest<{ providers: AIProviderStatus[] }>('/settings');
      setProviders(settingsRes.providers);
    } catch {
      // Viewer may still load integrations cleanly
    }
    try {
      const rRes = await apiRequest<NonNullable<typeof readiness>>('/diagnostics/readiness');
      setReadiness(rRes);
      const dRes = await apiRequest<{ diagnostics: DatabaseDiagnostics }>('/diagnostics/database');
      setDbDiag(dRes.diagnostics);
    } catch {
      setDbDiag(null);
      setReadiness(null);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const filtered = useMemo(
    () => integrations.filter((i) => matchesFilter(i, filter)),
    [integrations, filter],
  );

  const handleStore = async (id: string) => {
    setNotice(null);
    setErrorMsg(null);
    try {
      await apiRequest(`/integrations/${id}/connect`, {
        method: 'POST',
        body: JSON.stringify({ credentials: { token: tokenValue }, permissions: ['read'] }),
      });
      setTokenValue('');
      setSelectedId(null);
      setNotice(`Credentials encrypted with AES-256-GCM keyring for ${id}. Run a read-only probe to verify connectivity.`);
      await load();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleDisconnect = async (id: string) => {
    setNotice(null);
    setErrorMsg(null);
    try {
      await apiRequest(`/integrations/${id}/disconnect`, { method: 'POST' });
      setNotice(`Disconnected ${id} and wiped stored credentials from vault.`);
      if (diag?.integration.id === id) setDiag(null);
      await load();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const handleToggle = async (intg: IntegrationRecord) => {
    setNotice(null);
    setErrorMsg(null);
    try {
      await apiRequest(`/integrations/${intg.id}/toggle`, {
        method: 'POST',
        body: JSON.stringify({ disabled: !intg.disabled }),
      });
      setNotice(`${intg.name} ${intg.disabled ? 'enabled' : 'disabled'}.`);
      await load();
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const openDiagnostics = async (id: string) => {
    setErrorMsg(null);
    try {
      const res = await apiRequest<IntegrationDiagnosticsPayload>(`/integrations/${id}/diagnostics`);
      setDiag(res);
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const runDueProbes = async () => {
    setBusyAction('probes');
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ outcomes: Array<{ integrationId: string; status: string }> }>(
        '/integrations/probes/run',
        { method: 'POST' },
      );
      setNotice(
        res.outcomes.length === 0
          ? 'No stored credentials due for probing.'
          : `Health probes completed: ${res.outcomes.map((o) => `${o.integrationId}=${o.status}`).join(', ')}.`,
      );
      await load();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const verifyAiProvider = async (id: string) => {
    setBusyAction(`verify-${id}`);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        verification: { provider: string; status: string; failureCategory: string | null; error: string | null; latencyMs: number };
      }>(`/ai/providers/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ mode: 'metadata_health_check' }),
      });
      const v = res.verification;
      setNotice(
        `${v.provider} verification: ${v.status}${v.latencyMs ? ` (${v.latencyMs}ms)` : ''}${v.error ? ` — ${v.error}` : ''}`,
      );
      await load();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const runLocalInspect = async () => {
    const res = await apiRequest<{
      inspection: { fileCountSample: number; hasPackageJson: boolean; hasPostgresMigration: boolean; checkedAt: string };
    }>('/integrations/github/local-inspect');
    setRepoInfo(
      `Verified local repo (${res.inspection.checkedAt}): ${res.inspection.fileCountSample} project files · package.json=${res.inspection.hasPackageJson} · postgresMigration=${res.inspection.hasPostgresMigration}`,
    );
    await load();
  };

  const handleQuickPaste = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickSecret.trim()) return;
    setBusyAction('quick-paste');
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string; label: string }>('/integrations/quick-connect', {
        method: 'POST',
        body: JSON.stringify({ secret: quickSecret.trim(), targetId: quickTarget }),
      });
      setQuickSecret('');
      setQuickTarget('auto');
      setNotice(res.message);
      await load();
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartOAuth = async (kind: 'google_bundle' | 'github' | 'meta_ads') => {
    setBusyAction(`oauth-${kind}`);
    setNotice(null);
    setErrorMsg(null);
    const redirectUri = `${window.location.origin}/integrations/oauth/callback`;
    try {
      const endpoint =
        kind === 'google_bundle'
          ? '/integrations/oauth/google-bundle/begin'
          : `/integrations/${kind}/oauth/begin`;
      const res = await apiRequest<{ authorizationUrl: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ redirectUri }),
      });
      window.location.href = res.authorizationUrl;
    } catch (err) {
      setShowOAuthSetup(true);
      setErrorMsg((err as Error).message);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">Integrations & Readiness</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Truthful configuration, connection, health, and verification states. Zero secrets exposed.
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            disabled={busyAction === 'probes'}
            onClick={() => void runDueProbes()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 px-3.5 py-2 text-xs font-medium text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 disabled:opacity-50"
          >
            <Activity className="h-3.5 w-3.5" /> {busyAction === 'probes' ? 'Probing...' : 'Run Health Probes'}
          </button>
        )}
      </header>

      {notice && (
        <div className="rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50/90 dark:bg-sky-950/70 px-4 py-2.5 text-xs text-sky-900 dark:text-sky-200">{notice}</div>
      )}
      {errorMsg && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/90 dark:bg-rose-950/70 px-4 py-2.5 text-xs text-rose-800 dark:text-rose-200">{errorMsg}</div>
      )}
      {repoInfo && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/90 dark:bg-emerald-950/70 px-4 py-2.5 text-xs text-emerald-900 dark:text-emerald-200 font-mono-tech">
          {repoInfo}
        </div>
      )}

      {/* Quick Connect: 1-Click Account Bundles + Smart Auto-Detect Paste */}
      {canManage && (
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <Zap className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                Quick Connect (fastest way to link)
                {quickStatus?.persistence?.enabled ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-950 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:text-emerald-300">
                    <Lock className="h-2.5 w-2.5" /> Saved permanently ({quickStatus.persistence.databaseId})
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 dark:bg-amber-950 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300">
                    Local storage only
                  </span>
                )}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                No single link exists for every unrelated company — each platform requires its own approval for security.
                Use one <strong>Google Sign-In</strong> to cover <strong>Gmail + Calendar + Google Ads</strong> together, or paste any key below and VANTA auto-detects where it belongs.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowOAuthSetup((v) => !v)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
            >
              {showOAuthSetup ? 'Hide setup' : 'One-time OAuth setup'}
            </button>
          </div>

          {/* 1-Click OAuth Bundle Buttons */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <button
              type="button"
              disabled={busyAction === 'oauth-google_bundle'}
              onClick={() => void handleStartOAuth('google_bundle')}
              className="flex items-center justify-between gap-2 rounded-xl border border-sky-200/80 dark:border-sky-800/80 bg-white/85 dark:bg-slate-900/80 px-3.5 py-2.5 text-left hover:border-sky-400 hover:bg-sky-50/70 dark:hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-white">Connect Google Account</p>
                <p className="text-[10.5px] text-slate-500 dark:text-slate-400">Gmail · Calendar · Google Ads (1 link)</p>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  quickStatus?.googleBundleConfigured
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {quickStatus?.googleBundleConfigured ? 'Ready' : 'Needs ID'}
              </span>
            </button>

            <button
              type="button"
              disabled={busyAction === 'oauth-github'}
              onClick={() => void handleStartOAuth('github')}
              className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white/85 dark:bg-slate-900/80 px-3.5 py-2.5 text-left hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-white">Connect GitHub</p>
                <p className="text-[10.5px] text-slate-500 dark:text-slate-400">Read-only account & repos</p>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  quickStatus?.githubConfigured
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {quickStatus?.githubConfigured ? 'Ready' : 'Needs ID'}
              </span>
            </button>

            <button
              type="button"
              disabled={busyAction === 'oauth-meta_ads'}
              onClick={() => void handleStartOAuth('meta_ads')}
              className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white/85 dark:bg-slate-900/80 px-3.5 py-2.5 text-left hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-60"
            >
              <div>
                <p className="text-xs font-semibold text-slate-900 dark:text-white">Connect Meta Ads</p>
                <p className="text-[10.5px] text-slate-500 dark:text-slate-400">Read-only campaign metrics</p>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  quickStatus?.metaConfigured
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                    : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {quickStatus?.metaConfigured ? 'Ready' : 'Needs ID'}
              </span>
            </button>
          </div>

          {showOAuthSetup && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-900/70 p-3 text-[11px] text-slate-600 dark:text-slate-300 space-y-1">
              <p className="font-semibold text-slate-800 dark:text-white">To enable 1-click sign-in buttons, add these once in your server env vars:</p>
              <p className="font-mono text-[10.5px]">• Google (covers Gmail + Calendar + Ads): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET</p>
              <p className="font-mono text-[10.5px]">• GitHub: GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET</p>
              <p className="font-mono text-[10.5px]">• Meta Ads: META_APP_ID, META_APP_SECRET</p>
              <p className="font-mono text-[10.5px] text-sky-700 dark:text-sky-400">
                Callback URL: {typeof window !== 'undefined' ? `${window.location.origin}/integrations/oauth/callback` : '/integrations/oauth/callback'}
              </p>
            </div>
          )}

          {/* Smart Auto-Detect Single Paste Box */}
          <form onSubmit={(e) => void handleQuickPaste(e)} className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Link2 className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="password"
                value={quickSecret}
                onChange={(e) => setQuickSecret(e.target.value)}
                placeholder="Or paste any API key / token once (Gemini, OpenAI, Anthropic, GitHub, Supabase, Meta)…"
                autoComplete="off"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-900 py-2 pl-9 pr-3 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:border-sky-400"
              />
            </div>
            <select
              value={quickTarget}
              onChange={(e) => setQuickTarget(e.target.value)}
              aria-label="Service target"
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-900 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 outline-none focus:border-sky-400"
            >
              <option value="auto">Auto-detect</option>
              <option value="gemini">Google Gemini</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic Claude</option>
              <option value="github">GitHub</option>
              <option value="supabase">Supabase</option>
              <option value="cloudflare">Cloudflare</option>
              <option value="vercel">Vercel</option>
              <option value="metricool">Metricool</option>
              <option value="meta_ads">Meta Ads</option>
              <option value="caravan_api">CARAVAN API</option>
            </select>
            <button
              type="submit"
              disabled={!quickSecret.trim() || busyAction === 'quick-paste'}
              className="rounded-xl bg-slate-900 dark:bg-sky-500 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-sky-400 disabled:opacity-50 transition-colors"
            >
              {busyAction === 'quick-paste' ? 'Linking…' : 'Link'}
            </button>
          </form>
        </section>
      )}

      {/* AI Provider Readiness Panel */}
      {providers.length > 0 && (
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-sky-600" />
            <h2 className="text-sm font-semibold text-slate-900">AI Provider Readiness</h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {providers.map((p) => (
              <div key={p.id} className="rounded-xl border border-slate-200/70 bg-white/70 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">{p.label}</span>
                  <StatusBadge status={p.capabilityStatus} />
                </div>
                <div className="flex flex-wrap gap-1 text-[10px]">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                    Configured: {p.configured ? 'yes' : 'no'}
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                    Verified: {p.verified ? 'yes' : 'no'}
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                    Health: {p.healthStatus}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">Model: {p.selectedModel}</p>
                {p.lastFailureCategory && (
                  <p className="text-[10px] text-amber-700">Last failure: {p.lastFailureCategory}</p>
                )}
                {p.nextRecommendedAction && (
                  <p className="text-[10px] text-slate-500">{p.nextRecommendedAction}</p>
                )}
                {canManage && p.id === 'gemini' && (
                  <button
                    type="button"
                    disabled={busyAction === 'verify-gemini'}
                    onClick={() => void verifyAiProvider('gemini')}
                    className="mt-1 inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-medium text-sky-800 hover:bg-sky-100 disabled:opacity-50"
                  >
                    {busyAction === 'verify-gemini' ? 'Checking...' : 'Verify Gemini'}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* v0.5 Staging Environment & CI Status Panel */}
      {readiness && (
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Staging &amp; CI Verification</h2>
              <p className="text-[11px] text-slate-500">
                Environment: <strong className="uppercase text-slate-800">{readiness.report.environment}</strong>
                {' · '}
                Staging Ready: <strong className="text-slate-800">{readiness.report.stagingReady ? 'yes' : 'no'}</strong>
              </p>
            </div>
            <StatusBadge
              status={
                readiness.ciStatus.status === 'awaiting_configuration'
                  ? 'awaiting_configuration'
                  : readiness.ciStatus.buildVerificationStatus === 'passing'
                    ? 'operational'
                    : readiness.ciStatus.buildVerificationStatus === 'failing'
                      ? 'unavailable'
                      : 'partially_operational'
              }
              label={`CI: ${readiness.ciStatus.buildVerificationStatus.replace(/_/g, ' ').toUpperCase()}`}
            />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2">
              <p className="text-[10px] text-slate-400">Verified</p>
              <p className="font-semibold text-emerald-700">{readiness.report.summary.verified ?? 0}</p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2">
              <p className="text-[10px] text-slate-400">Unverified</p>
              <p className="font-semibold text-sky-700">{readiness.report.summary.configured_unverified ?? 0}</p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2">
              <p className="text-[10px] text-slate-400">Missing Config</p>
              <p className="font-semibold text-amber-700">{readiness.report.summary.missing_configuration ?? 0}</p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2">
              <p className="text-[10px] text-slate-400">Invalid Config</p>
              <p className="font-semibold text-rose-700">{readiness.report.summary.invalid_configuration ?? 0}</p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2">
              <p className="text-[10px] text-slate-400">Failures</p>
              <p className="font-semibold text-rose-700">{readiness.report.summary.operational_failure ?? 0}</p>
            </div>
          </div>
          <p className="text-[11px] text-slate-600">{readiness.ciStatus.note}</p>
          {readiness.ciStatus.latestRun && (
            <div className="flex flex-wrap gap-3 text-[11px] text-slate-600">
              <span>Latest: <strong>{readiness.ciStatus.latestRun.name}</strong> ({readiness.ciStatus.latestRun.conclusion ?? readiness.ciStatus.latestRun.status})</span>
              {readiness.ciStatus.lastSuccessfulRun && (
                <span>Last pass: {formatDateTime(readiness.ciStatus.lastSuccessfulRun.updatedAt)}</span>
              )}
              {readiness.ciStatus.lastFailedRun && (
                <span>Last fail: {formatDateTime(readiness.ciStatus.lastFailedRun.updatedAt)}</span>
              )}
            </div>
          )}
        </section>
      )}

      {/* Database Readiness Panel */}
      {dbDiag && (
        <section className="glass-panel rounded-2xl p-5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-sky-600" />
              <h2 className="text-sm font-semibold text-slate-900">Database Diagnostics</h2>
            </div>
            <StatusBadge status={dbDiag.healthy ? 'healthy' : 'unavailable'} />
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2.5">
              <p className="text-[10px] text-slate-400 uppercase">Engine</p>
              <p className="font-medium text-slate-800">{dbDiag.dialect.toUpperCase()} · {dbDiag.latencyMs ?? '—'} ms</p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2.5">
              <p className="text-[10px] text-slate-400 uppercase">Migrations</p>
              <p className="font-medium text-slate-800">
                {dbDiag.migrations.applied.length}/{dbDiag.migrations.expected.length} applied
                {dbDiag.migrations.checksumDrifts.length > 0 ? ' (DRIFT!)' : ''}
              </p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2.5">
              <p className="text-[10px] text-slate-400 uppercase">Pool (total/idle/wait)</p>
              <p className="font-medium text-slate-800">
                {dbDiag.pool.total}/{dbDiag.pool.idle}/{dbDiag.pool.waiting}
              </p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2.5">
              <p className="text-[10px] text-slate-400 uppercase">Backups</p>
              <p className="font-medium text-slate-800">{dbDiag.backup.configured ? dbDiag.backup.provider : 'Not configured'}</p>
            </div>
            <div className="rounded-xl bg-white/70 border border-slate-200/70 p-2.5">
              <p className="text-[10px] text-slate-400 uppercase">Recovery</p>
              <p className="font-medium text-slate-800">
                {dbDiag.recovery.expiredRunningTasks} exp · {dbDiag.recovery.blockedUnknownEffectTasks} blk
              </p>
            </div>
          </div>
          <p className="text-[11px] text-slate-500">{dbDiag.backup.note}</p>
        </section>
      )}

      {/* Filter Bar */}
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            onClick={() => setFilter(f.key)}
            className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
              filter === f.key
                ? 'bg-sky-600 text-white shadow-sm'
                : 'border border-slate-200 bg-white/75 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Integration Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.length === 0 && (
          <p className="col-span-full rounded-2xl border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500">
            No integrations match the selected filter.
          </p>
        )}
        {filtered.map((intg) => (
          <article key={intg.id} className={`glass-panel rounded-2xl p-5 space-y-3 ${intg.disabled ? 'opacity-70' : ''}`}>
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{intg.category}</p>
                <h2 className="text-base font-semibold text-slate-900">{intg.name}</h2>
              </div>
              <StatusBadge status={intg.disabled ? 'unavailable' : intg.capabilityStatus} label={intg.disabled ? 'Disabled' : undefined} />
            </div>
            <p className="text-xs text-slate-600">{intg.description}</p>
            <div className="flex flex-wrap gap-1.5">
              <StatusBadge
                status={intg.credentialConfigured ? 'partially_operational' : 'awaiting_configuration'}
                label={`Config: ${intg.credentialConfigured ? 'present' : 'missing'}`}
              />
              <StatusBadge status={intg.connectionStatus} label={`Conn: ${intg.connectionStatus}`} />
              <StatusBadge status={intg.healthStatus} label={`Health: ${intg.healthStatus}`} />
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                Scope: {intg.permissionLevel ?? 'none'}
              </span>
              {intg.requiresAdultAccount && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                  <ShieldAlert className="h-3 w-3" /> Adult account req.
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-600">
              <div>
                <span className="text-slate-400">Last verified:</span>{' '}
                {intg.lastVerifiedAt ? formatDateTime(intg.lastVerifiedAt) : 'Never'}
              </div>
              <div>
                <span className="text-slate-400">Last success:</span>{' '}
                {intg.lastSuccessAt ? formatDateTime(intg.lastSuccessAt) : 'Never'}
              </div>
              <div>
                <span className="text-slate-400">Last probe latency:</span>{' '}
                {intg.lastProbeLatencyMs !== null && intg.lastProbeLatencyMs !== undefined ? `${intg.lastProbeLatencyMs} ms` : '—'}
              </div>
              <div>
                <span className="text-slate-400">Last failure:</span>{' '}
                {intg.lastFailureCategory ?? 'None'}
              </div>
            </div>

            {intg.nextRecommendedAction && (
              <p className="rounded-lg bg-sky-50/70 border border-sky-200/60 px-2.5 py-1.5 text-[11px] text-sky-900">
                <strong className="font-semibold">Next action:</strong> {intg.nextRecommendedAction}
              </p>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => void openDiagnostics(intg.id)}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Activity className="h-3.5 w-3.5" /> Diagnostics
              </button>
              {intg.id === 'github' && (
                <button
                  type="button"
                  onClick={() => void runLocalInspect()}
                  className="inline-flex items-center gap-1 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100"
                >
                  <FolderSearch className="h-3.5 w-3.5" /> Local Repo Check
                </button>
              )}
              {canManage && intg.id !== 'browser_automation' && (
                <>
                  <button
                    type="button"
                    onClick={() => setSelectedId(selectedId === intg.id ? null : intg.id)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Lock className="h-3.5 w-3.5" /> {intg.hasStoredSecret ? 'Update Secret' : 'Add Secret'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggle(intg)}
                    className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white/80 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Power className="h-3.5 w-3.5" /> {intg.disabled ? 'Enable' : 'Disable'}
                  </button>
                  {intg.hasStoredSecret && (
                    <button
                      type="button"
                      onClick={() => void handleDisconnect(intg.id)}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
                    >
                      <Unplug className="h-3.5 w-3.5" /> Disconnect
                    </button>
                  )}
                </>
              )}
            </div>

            {selectedId === intg.id && (
              <div className="flex gap-2 pt-2">
                <input
                  type="password"
                  value={tokenValue}
                  onChange={(e) => setTokenValue(e.target.value)}
                  placeholder="Enter read-only token (stored encrypted)"
                  className="flex-1 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  disabled={tokenValue.length < 4}
                  onClick={() => void handleStore(intg.id)}
                  className="rounded-xl bg-sky-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  Save
                </button>
              </div>
            )}
          </article>
        ))}
      </div>

      {/* Detailed Diagnostics Drawer/Modal (never displays tokens or secrets) */}
      {diag && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-sm">
          <div className="glass-panel w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white/95 p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Integration Diagnostics</p>
                <h3 className="text-lg font-semibold text-slate-900">{diag.integration.name}</h3>
              </div>
              <button
                type="button"
                onClick={() => setDiag(null)}
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
                aria-label="Close diagnostics"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {diag.registry && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1">
                <p><strong>Auth mode:</strong> {diag.registry.authMode}</p>
                <p><strong>Capabilities:</strong> {diag.registry.truthfulCapabilityNote}</p>
                <p><strong>Reconnect guidance:</strong> {diag.registry.reconnectGuidance}</p>
                {diag.envPresence.required.length > 0 && (
                  <p>
                    <strong>Env vars:</strong>{' '}
                    {diag.envPresence.required.map((name) => `${name} (${diag.envPresence.present.includes(name) ? 'set' : 'unset'})`).join(', ')}
                  </p>
                )}
              </div>
            )}

            <div>
              <h4 className="text-xs font-semibold text-slate-800 mb-2">Recent Health Probes</h4>
              {diag.probeHistory.length === 0 ? (
                <p className="text-xs text-slate-500">No health probes recorded yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {diag.probeHistory.map((p) => (
                    <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/70 px-3 py-1.5 text-[11px]">
                      <span className="font-medium text-slate-800">{p.status} (HTTP {p.http_status ?? '—'}) · {p.latency_ms}ms</span>
                      <span className="text-slate-400">{formatDateTime(p.checked_at)}</span>
                      {p.error_summary && <p className="w-full text-amber-800">{p.error_summary}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h4 className="text-xs font-semibold text-slate-800 mb-2">Recent Audit Events</h4>
              {diag.recentAuditEvents.length === 0 ? (
                <p className="text-xs text-slate-500">No integration audit events recorded yet.</p>
              ) : (
                <div className="space-y-1">
                  {diag.recentAuditEvents.map((e) => (
                    <div key={e.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5 text-[11px]">
                      <span className="text-slate-800">{e.action} · <strong>{e.outcome}</strong></span>
                      <span className="text-slate-400">{formatDateTime(e.created_at)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
