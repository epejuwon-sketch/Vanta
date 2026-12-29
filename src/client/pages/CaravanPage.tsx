import React, { useEffect, useState } from 'react';
import { Plus, AlertTriangle } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatNgn } from '../lib/api';
import type { BudgetLineItem, ExpenseRecord, IntegrationRecord } from '../../shared/types';

interface CaravanPayload {
  workspace: {
    name: string;
    lifecycleStage: string;
    billingEnabled: boolean;
    summary: string;
    targetAudiences: string[];
    fundingCategories: string[];
    objectives: Array<{ id: string; title: string; status: string }>;
    revenueModelProposal: string;
    launchReadiness: Array<{ item: string; status: string }>;
  } | null;
  analytics: {
    visitors: number | null;
    registrations: number | null;
    activeUsers: number | null;
    conversionRate: number | null;
    paidCustomers: number | null;
    revenueNgn: number | null;
    partnerships: number;
    note: string;
  };
  prospects: Array<{
    id: string;
    organisation: string;
    contact_name: string;
    contact_email: string;
    category: string;
    status: string;
    opted_out: number;
  }>;
  fundingOpportunities: Array<{
    id: string;
    title: string;
    provider: string;
    category: string;
    source_url: string;
    eligibility: string;
    deadline: string | null;
    funding_amount: string;
    verification_status: string;
  }>;
  campaigns: Array<{
    id: string;
    title: string;
    channel: string;
    content_type: string;
    status: string;
    scheduled_for: string | null;
  }>;
  technicalStatus: IntegrationRecord[];
}

interface FinancePayload {
  budget: { name: string; totalProposedNgn: number; status: string } | null;
  totals: { allocatedNgn: number; committedNgn: number; actualNgn: number; remainingNgn: number; projectedNgn: number };
  billingEnabled: boolean;
  revenueStatus: string;
  lineItems: BudgetLineItem[];
  expenses: ExpenseRecord[];
  alerts: Array<{ severity: string; category: string; message: string }>;
  aiUsage: { totalCalls: number; failedCalls: number; inputTokens: number; outputTokens: number; estimatedCostUsd: number };
  reconciliationDate: string;
}

type CaravanTab = 'overview' | 'growth' | 'outreach' | 'marketing' | 'funding' | 'tech' | 'finance';

export const CaravanPage: React.FC = () => {
  const [tab, setTab] = useState<CaravanTab>('overview');
  const [data, setData] = useState<CaravanPayload | null>(null);
  const [finance, setFinance] = useState<FinancePayload | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Forms
  const [prospectOrg, setProspectOrg] = useState('');
  const [prospectEmail, setProspectEmail] = useState('');
  const [fundingTitle, setFundingTitle] = useState('');
  const [fundingProvider, setFundingProvider] = useState('');
  const [fundingUrl, setFundingUrl] = useState('');
  const [fundingElig, setFundingElig] = useState('');
  const [campTitle, setCampTitle] = useState('');
  const [expVendor, setExpVendor] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expCat, setExpCat] = useState('meta_ads');
  const [expAmt, setExpAmt] = useState('');

  const load = async () => {
    const [c, f] = await Promise.all([
      apiRequest<CaravanPayload>('/caravan/overview'),
      apiRequest<FinancePayload>('/finance'),
    ]);
    setData(c);
    setFinance(f);
  };

  useEffect(() => {
    void load();
  }, []);

  const addProspect = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest('/caravan/prospects', {
      method: 'POST',
      body: JSON.stringify({ organisation: prospectOrg, contactEmail: prospectEmail, status: 'identified' }),
    });
    setProspectOrg('');
    setProspectEmail('');
    setMsg('Prospect added (external outreach remains approval-gated).');
    await load();
  };

  const addFunding = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest('/caravan/funding', {
      method: 'POST',
      body: JSON.stringify({
        title: fundingTitle,
        provider: fundingProvider,
        category: 'Grants',
        sourceUrl: fundingUrl,
        eligibility: fundingElig,
        verificationStatus: 'pending',
      }),
    });
    setFundingTitle('');
    setFundingProvider('');
    setFundingUrl('');
    setFundingElig('');
    setMsg('Funding opportunity recorded as pending primary-source verification.');
    await load();
  };

  const addCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    await apiRequest('/caravan/campaigns', {
      method: 'POST',
      body: JSON.stringify({ title: campTitle, channel: 'linkedin', contentType: 'educational', status: 'draft' }),
    });
    setCampTitle('');
    setMsg('Campaign draft saved.');
    await load();
  };

  const proposeExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    try {
      const res = await apiRequest<{ blocked: boolean; reason: string }>('/finance/expenses', {
        method: 'POST',
        body: JSON.stringify({
          category: expCat,
          vendor: expVendor,
          description: expDesc,
          amountNgn: Number(expAmt),
        }),
      });
      setExpVendor('');
      setExpDesc('');
      setExpAmt('');
      setMsg(res.reason);
      await load();
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">CARAVAN Workspace</h1>
          <p className="text-sm text-slate-500">
            Funding discovery &amp; access platform · Development &amp; pre-launch readiness · Billing disabled.
          </p>
        </div>
        <StatusBadge status="pre_launch" />
      </header>

      <div className="flex flex-wrap gap-1.5 rounded-2xl border border-white/80 bg-white/60 p-1.5 w-fit">
        {(
          [
            ['overview', 'Business'],
            ['growth', 'Growth'],
            ['outreach', 'Outreach'],
            ['marketing', 'Marketing'],
            ['funding', 'Funding Intel'],
            ['tech', 'Tech Ops'],
            ['finance', 'Financial Centre'],
          ] as Array<[CaravanTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === id ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-white/80'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {msg && (
        <div className="rounded-xl border border-sky-200 bg-sky-50/90 px-4 py-2.5 text-xs text-sky-900">{msg}</div>
      )}

      {tab === 'overview' && data?.workspace && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <section className="glass-panel rounded-2xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-800">Business Profile</h2>
            <p className="text-xs text-slate-600 leading-relaxed">{data.workspace.summary}</p>
            <div>
              <p className="text-xs font-medium text-slate-700 mb-2">11 Funding Categories</p>
              <div className="flex flex-wrap gap-1.5">
                {data.workspace.fundingCategories.map((c) => (
                  <span key={c} className="rounded-full bg-sky-50 border border-sky-200/70 px-2.5 py-0.5 text-[11px] text-sky-800">
                    {c}
                  </span>
                ))}
              </div>
            </div>
            <p className="text-xs text-slate-600">
              <strong className="text-slate-800">Revenue Model Proposal:</strong> {data.workspace.revenueModelProposal}
            </p>
          </section>

          <section className="glass-panel rounded-2xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-slate-800">Launch Readiness Checklist</h2>
            <div className="space-y-2">
              {data.workspace.launchReadiness.map((item) => (
                <div key={item.item} className="glass-card-subtle rounded-xl px-3 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <span className="text-slate-700">{item.item}</span>
                  <StatusBadge status={item.status} />
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {tab === 'growth' && data && (
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-800">Growth Dashboard</h2>
          <div className="rounded-xl border border-amber-200/80 bg-amber-50/80 px-4 py-3 text-xs text-amber-800">
            {data.analytics.note}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            {[
              ['Visitors', 'Unavailable'],
              ['Registrations', 'Unavailable'],
              ['Active Users', 'Unavailable'],
              ['Conversion Rate', 'Unavailable'],
              ['Paid Customers', 'Unavailable'],
              ['Revenue (NGN)', 'Unavailable'],
              ['Confirmed Partnerships', String(data.analytics.partnerships)],
              ['Prospects Pipeline', String(data.prospects.length)],
            ].map(([k, v]) => (
              <div key={k} className="glass-card-subtle rounded-xl p-3.5">
                <p className="text-slate-500">{k}</p>
                <p className="mt-1 text-base font-semibold text-slate-800">{v}</p>
              </div>
            ))}
          </div>
        </section>
      )}

      {tab === 'outreach' && data && (
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-800">Outreach Management (Opt-Out Enforced)</h2>
          <form onSubmit={addProspect} className="flex flex-col sm:flex-row gap-2">
            <input
              required
              value={prospectOrg}
              onChange={(e) => setProspectOrg(e.target.value)}
              placeholder="Organisation name"
              className="flex-1 rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs"
            />
            <input
              value={prospectEmail}
              onChange={(e) => setProspectEmail(e.target.value)}
              placeholder="Verified contact email (optional)"
              className="flex-1 rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs"
            />
            <button type="submit" className="inline-flex items-center justify-center gap-1 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700">
              <Plus className="h-3.5 w-3.5" /> Add Prospect
            </button>
          </form>
          {data.prospects.length === 0 ? (
            <p className="text-xs text-slate-500">No prospects recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {data.prospects.map((p) => (
                <div key={p.id} className="glass-card-subtle rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-semibold text-slate-800">{p.organisation}</p>
                    <p className="text-slate-500">{p.contact_email || 'No email recorded'} · {p.category}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={p.opted_out ? 'opted_out' : p.status} />
                    {!p.opted_out && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/caravan/prospects/${p.id}/opt-out`, { method: 'PATCH' });
                          await load();
                        }}
                        className="rounded-lg border border-rose-200 px-2 py-1 text-[11px] text-rose-700 hover:bg-rose-50"
                      >
                        Mark Opt-Out
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'marketing' && data && (
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-800">Marketing Content Calendar (Drafts Only)</h2>
          <form onSubmit={addCampaign} className="flex flex-col sm:flex-row gap-2">
            <input
              required
              value={campTitle}
              onChange={(e) => setCampTitle(e.target.value)}
              placeholder="Campaign or educational content title"
              className="flex-1 rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs"
            />
            <button type="submit" className="inline-flex items-center justify-center gap-1 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700">
              <Plus className="h-3.5 w-3.5" /> Add Draft
            </button>
          </form>
          {data.campaigns.length === 0 ? (
            <p className="text-xs text-slate-500">No campaign drafts created yet.</p>
          ) : (
            <div className="space-y-2">
              {data.campaigns.map((c) => (
                <div key={c.id} className="glass-card-subtle rounded-xl px-4 py-3 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-semibold text-slate-800">{c.title}</p>
                    <p className="text-slate-500 capitalize">{c.channel} · {c.content_type}</p>
                  </div>
                  <StatusBadge status={c.status} />
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'funding' && data && (
        <section className="glass-panel rounded-2xl p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-800">Funding Intelligence (Primary-Source Evidence)</h2>
          <form onSubmit={addFunding} className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input required value={fundingTitle} onChange={(e) => setFundingTitle(e.target.value)} placeholder="Programme title" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
            <input required value={fundingProvider} onChange={(e) => setFundingProvider(e.target.value)} placeholder="Original funding provider" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
            <input required type="url" value={fundingUrl} onChange={(e) => setFundingUrl(e.target.value)} placeholder="Primary source URL (https://...)" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
            <input required value={fundingElig} onChange={(e) => setFundingElig(e.target.value)} placeholder="Eligibility summary" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
            <button type="submit" className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700">
              <Plus className="h-3.5 w-3.5" /> Record Opportunity (Pending Verification)
            </button>
          </form>
          {data.fundingOpportunities.length === 0 ? (
            <p className="text-xs text-slate-500">No funding opportunities recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {data.fundingOpportunities.map((f) => (
                <div key={f.id} className="glass-card-subtle rounded-xl p-3.5 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-slate-800">{f.title}</p>
                    <StatusBadge status={f.verification_status} />
                  </div>
                  <p className="text-slate-600">{f.provider} · {f.category}</p>
                  <p className="text-slate-500">{f.eligibility}</p>
                  <a href={f.source_url} target="_blank" rel="noreferrer" className="text-sky-700 hover:underline break-all">
                    {f.source_url}
                  </a>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'tech' && data && (
        <section className="glass-panel rounded-2xl p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-800">Technical Operations</h2>
          <div className="space-y-2">
            {data.technicalStatus.map((i) => (
              <div key={i.id} className="glass-card-subtle rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div>
                  <p className="font-semibold text-slate-800">{i.name}</p>
                  <p className="text-slate-500">{i.unsupportedNotes || i.description}</p>
                </div>
                <StatusBadge status={i.capabilityStatus} />
              </div>
            ))}
          </div>
        </section>
      )}

      {tab === 'finance' && finance && (
        <div className="space-y-5">
          <section className="glass-panel rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-800">Financial Governance Centre — ₦100,000 Planning Proposal</h2>
                <p className="text-xs text-amber-800">
                  Planning allocations are NOT permission to spend. All commitments require adult-authorized approval. Billing is disabled.
                </p>
              </div>
              <span className="font-mono-tech text-[11px] text-slate-500">Reconciled: {finance.reconciliationDate}</span>
            </div>

            {finance.alerts.length > 0 && (
              <div className="space-y-1.5">
                {finance.alerts.map((a, idx) => (
                  <div key={idx} className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span>{a.message}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="glass-card-subtle rounded-xl p-3">
                <p className="text-slate-500">Proposed Budget</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">{formatNgn(finance.totals.allocatedNgn)}</p>
              </div>
              <div className="glass-card-subtle rounded-xl p-3">
                <p className="text-slate-500">Committed</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">{formatNgn(finance.totals.committedNgn)}</p>
              </div>
              <div className="glass-card-subtle rounded-xl p-3">
                <p className="text-slate-500">Actual Spend</p>
                <p className="mt-1 text-lg font-semibold text-slate-900">{formatNgn(finance.totals.actualNgn)}</p>
              </div>
              <div className="glass-card-subtle rounded-xl p-3">
                <p className="text-slate-500">Remaining</p>
                <p className="mt-1 text-lg font-semibold text-emerald-700">{formatNgn(finance.totals.remainingNgn)}</p>
              </div>
            </div>

            <div className="space-y-2.5">
              {finance.lineItems.map((line) => {
                const used = line.committedNgn + line.actualNgn;
                const pct = line.allocatedNgn > 0 ? Math.min(100, (used / line.allocatedNgn) * 100) : 0;
                return (
                  <div key={line.id} className="glass-card-subtle rounded-xl p-3 text-xs space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-800">{line.label}</span>
                      <span className="font-mono-tech text-slate-600">
                        {formatNgn(used)} / {formatNgn(line.allocatedNgn)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-200/80 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${pct >= 100 ? 'bg-rose-500' : pct >= line.alertThresholdPct ? 'bg-amber-500' : 'bg-sky-500'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="glass-panel rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-800">Propose Expense (Routes to Adult Authorizer Approval)</h3>
            <form onSubmit={proposeExpense} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              <select value={expCat} onChange={(e) => setExpCat(e.target.value)} className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs">
                {finance.lineItems.map((l) => (
                  <option key={l.id} value={l.category}>{l.label}</option>
                ))}
              </select>
              <input required value={expVendor} onChange={(e) => setExpVendor(e.target.value)} placeholder="Vendor" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
              <input required type="number" min="1" value={expAmt} onChange={(e) => setExpAmt(e.target.value)} placeholder="Amount (₦)" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
              <input required value={expDesc} onChange={(e) => setExpDesc(e.target.value)} placeholder="Justification" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
              <button type="submit" className="sm:col-span-2 lg:col-span-4 rounded-xl bg-sky-600 py-2 text-xs font-medium text-white hover:bg-sky-700">
                Submit Expense Proposal for Approval
              </button>
            </form>
            <div className="pt-2 text-xs text-slate-600">
              AI Provider Usage: {finance.aiUsage.totalCalls} calls · {finance.aiUsage.inputTokens + finance.aiUsage.outputTokens} tokens · est. ${finance.aiUsage.estimatedCostUsd.toFixed(5)} USD
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
