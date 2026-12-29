import React, { useEffect, useState } from 'react';
import { Lock, FolderSearch, Unplug } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatDateTime } from '../lib/api';
import type { IntegrationRecord } from '../../shared/types';

export const IntegrationsPage: React.FC<{ canManage: boolean }> = ({ canManage }) => {
  const [integrations, setIntegrations] = useState<IntegrationRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tokenValue, setTokenValue] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [repoInfo, setRepoInfo] = useState<string | null>(null);

  const load = async () => {
    const res = await apiRequest<{ integrations: IntegrationRecord[] }>('/integrations');
    setIntegrations(res.integrations);
  };

  useEffect(() => {
    void load();
  }, []);

  const handleStore = async (id: string) => {
    setNotice(null);
    await apiRequest(`/integrations/${id}/connect`, {
      method: 'POST',
      body: JSON.stringify({ credentials: { token: tokenValue }, permissions: ['read'] }),
    });
    setTokenValue('');
    setSelectedId(null);
    setNotice(`Credentials encrypted with AES-256-GCM and saved for ${id}. External health verification remains required before write access.`);
    await load();
  };

  const handleDisconnect = async (id: string) => {
    await apiRequest(`/integrations/${id}/disconnect`, { method: 'POST' });
    setNotice(`Disconnected ${id} and wiped stored credentials from vault.`);
    await load();
  };

  const runLocalInspect = async () => {
    const res = await apiRequest<{ inspection: { fileCountSample: number; hasPackageJson: boolean; hasPostgresMigration: boolean; checkedAt: string } }>(
      '/integrations/github/local-inspect',
    );
    setRepoInfo(
      `Verified local repo (${res.inspection.checkedAt}): ${res.inspection.fileCountSample} project files · package.json=${res.inspection.hasPackageJson} · postgresMigration=${res.inspection.hasPostgresMigration}`,
    );
    await load();
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Integrations Registry</h1>
        <p className="text-sm text-slate-500">
          Honest capability descriptors with AES-256-GCM encrypted vault storage. No fabricated connections.
        </p>
      </header>

      {notice && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/90 px-4 py-2.5 text-xs text-sky-900">{notice}</div>
      )}
      {repoInfo && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/90 px-4 py-2.5 text-xs text-emerald-900 font-mono-tech">
          {repoInfo}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {integrations.map((intg) => (
          <article key={intg.id} className="glass-panel rounded-2xl p-5 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{intg.category}</p>
                <h2 className="text-base font-semibold text-slate-900">{intg.name}</h2>
              </div>
              <StatusBadge status={intg.capabilityStatus} />
            </div>
            <p className="text-xs text-slate-600">{intg.description}</p>
            <div className="flex flex-wrap gap-1.5">
              <StatusBadge status={intg.connectionStatus} label={`Conn: ${intg.connectionStatus}`} />
              <StatusBadge status={intg.authStatus} label={`Auth: ${intg.authStatus.replace(/_/g, ' ')}`} />
              <StatusBadge status={intg.healthStatus} label={`Health: ${intg.healthStatus}`} />
            </div>
            <p className="text-[11px] text-slate-500">
              <strong className="text-slate-700">Supported:</strong> {intg.supportedActions.join(', ')}
            </p>
            {intg.unsupportedNotes && (
              <p className="rounded-lg bg-amber-50/75 border border-amber-200/60 px-2.5 py-1.5 text-[11px] text-amber-800">
                {intg.unsupportedNotes}
              </p>
            )}
            {intg.lastSuccessAt && (
              <p className="text-[11px] text-emerald-700">Last verified op: {formatDateTime(intg.lastSuccessAt)}</p>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              {intg.id === 'github' && (
                <button
                  type="button"
                  onClick={() => void runLocalInspect()}
                  className="inline-flex items-center gap-1 rounded-xl border border-sky-200 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100"
                >
                  <FolderSearch className="h-3.5 w-3.5" /> Run Local Repo Check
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
                  placeholder="Enter API token (stored encrypted)"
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
    </div>
  );
};
