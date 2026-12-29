import React, { useEffect, useState } from 'react';
import { OctagonAlert, PlayCircle, Check, X } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatDateTime, formatNgn } from '../lib/api';
import type { ApprovalRecord, KillSwitchState, PublicUser } from '../../shared/types';

interface ControlPayload {
  killSwitch: KillSwitchState;
  approvals: ApprovalRecord[];
  securityEvents: Array<{
    id: string;
    actor_id: string;
    action: string;
    outcome: string;
    metadata_json: string;
    created_at: string;
  }>;
  currentUser: PublicUser;
  masterKeyIsEphemeral: boolean;
}

export const ControlPage: React.FC<{ onRefreshGlobal: () => void }> = ({ onRefreshGlobal }) => {
  const [data, setData] = useState<ControlPayload | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    const res = await apiRequest<ControlPayload>('/control');
    setData(res);
  };

  useEffect(() => {
    void load();
  }, []);

  const toggleKillSwitch = async (active: boolean) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/control/kill-switch', {
        method: 'POST',
        body: JSON.stringify({
          active,
          reason: reason.trim() || (active ? 'Manual emergency stop activated from Control Centre' : 'Manual reactivation after safety check'),
        }),
      });
      setReason('');
      setNotice(active ? 'Global Emergency Stop activated. Autonomous tasks stopped.' : 'VANTA execution reactivated.');
      await load();
      onRefreshGlobal();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const decide = async (id: string, decision: 'approved' | 'rejected') => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/approvals/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision, reason: `${decision} in Control Centre` }),
      });
      setNotice(`Approval ${decision}.`);
      await load();
      onRefreshGlobal();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!data) {
    return <div className="glass-panel rounded-2xl p-8 text-sm text-slate-500">Loading governance controls…</div>;
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Control &amp; Governance</h1>
        <p className="text-sm text-slate-500">
          Independent policy enforcement, adult-authorized approvals, security events, and global emergency stop.
        </p>
      </header>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">{error}</div>
      )}
      {notice && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-900">{notice}</div>
      )}

      {/* Global Kill Switch */}
      <section className={`rounded-3xl p-6 border ${data.killSwitch.active ? 'bg-rose-50/90 border-rose-200' : 'glass-panel'}`}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">Global Emergency Stop (Kill Switch)</h2>
              <StatusBadge status={data.killSwitch.active ? 'stopped' : 'operational'} />
            </div>
            <p className="text-xs text-slate-600">
              {data.killSwitch.active
                ? `STOPPED: ${data.killSwitch.reason} (activated ${formatDateTime(data.killSwitch.activatedAt)})`
                : 'Halts new autonomous execution, cancels queued/running tasks, suspends external writes, and preserves audit logs.'}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-2">
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Reason for stop / reactivation…"
              className="rounded-xl border border-slate-300/80 bg-white px-3 py-2 text-xs sm:w-64"
            />
            {data.killSwitch.active ? (
              <button
                type="button"
                onClick={() => void toggleKillSwitch(false)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <PlayCircle className="h-4 w-4" /> Reactivate System
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void toggleKillSwitch(true)}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-700"
              >
                <OctagonAlert className="h-4 w-4" /> Activate Kill Switch
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Approval Queue */}
      <section className="glass-panel rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-800">Human Approval Queue</h2>
          <span className="text-xs text-slate-500">
            Your adult-authorizer status:{' '}
            <strong className={data.currentUser.isAdultAuthorizer ? 'text-emerald-700' : 'text-amber-700'}>
              {data.currentUser.isAdultAuthorizer ? 'Authorized' : 'Restricted (non-adult account)'}
            </strong>
          </span>
        </div>
        {data.approvals.length === 0 ? (
          <p className="text-xs text-slate-500">No approvals requested yet.</p>
        ) : (
          <div className="space-y-2.5">
            {data.approvals.map((a) => (
              <div key={a.id} className="glass-card-subtle rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-slate-900">{a.title}</p>
                    <StatusBadge status={a.riskTier} />
                    {a.requiresAdultAuthorizer && <StatusBadge status="critical" label="Adult Authorizer Required" />}
                  </div>
                  <p className="text-slate-600">{a.summary}</p>
                  {a.estimatedCostNgn > 0 && (
                    <p className="font-medium text-slate-800">Proposed amount: {formatNgn(a.estimatedCostNgn)}</p>
                  )}
                </div>
                {a.status === 'pending' ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void decide(a.id, 'approved')}
                      className="inline-flex items-center gap-1 rounded-xl bg-emerald-600 px-3 py-1.5 font-medium text-white hover:bg-emerald-700"
                    >
                      <Check className="h-3.5 w-3.5" /> Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => void decide(a.id, 'rejected')}
                      className="inline-flex items-center gap-1 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 font-medium text-rose-700 hover:bg-rose-100"
                    >
                      <X className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                ) : (
                  <StatusBadge status={a.status} />
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Security Events */}
      <section className="glass-panel rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-800">Security &amp; Policy Escalation Log</h2>
        {data.securityEvents.length === 0 ? (
          <p className="text-xs text-slate-500">No denied or escalated security events.</p>
        ) : (
          <div className="space-y-2">
            {data.securityEvents.map((e) => (
              <div key={e.id} className="glass-card-subtle rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-mono-tech text-slate-800">{e.action}</span>
                <div className="flex items-center gap-2">
                  <StatusBadge status={e.outcome} />
                  <span className="text-[11px] text-slate-400">{formatDateTime(e.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
