import React, { useEffect, useState } from 'react';
import { Search, Plus, Trash2, ShieldAlert } from 'lucide-react';
import { StatusBadge } from '../components/StatusBadge';
import { apiRequest, formatDateTime } from '../lib/api';
import type { MemoryCategory, MemoryRecord, StatementClassification } from '../../shared/types';

interface KnowledgeDoc {
  id: string;
  title: string;
  source_url: string | null;
  injection_flagged: number;
  verification_status: string;
  created_at: string;
}

export const MemoryPage: React.FC<{ canDelete: boolean }> = ({ canDelete }) => {
  const [records, setRecords] = useState<MemoryRecord[]>([]);
  const [documents, setDocuments] = useState<KnowledgeDoc[]>([]);
  const [category, setCategory] = useState<MemoryCategory | ''>('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [newSource, setNewSource] = useState('');
  const [newCat, setNewCat] = useState<MemoryCategory>('business');
  const [newType, setNewType] = useState<StatementClassification>('fact');

  const load = async (cat = category, q = query) => {
    const params = new URLSearchParams();
    if (cat) params.set('category', cat);
    if (q.trim()) params.set('q', q.trim());
    const res = await apiRequest<{ records: MemoryRecord[]; documents: KnowledgeDoc[] }>(`/memory?${params.toString()}`);
    setRecords(res.records);
    setDocuments(res.documents);
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/memory', {
        method: 'POST',
        body: JSON.stringify({
          category: newCat,
          title: newTitle,
          content: newContent,
          source: newSource,
          statementType: newType,
          confidence: newType === 'assumption' ? 0.5 : 0.85,
          verificationStatus: newType === 'assumption' ? 'assumption' : 'unverified',
          permissions: 'workspace',
        }),
      });
      setNewTitle('');
      setNewContent('');
      setNewSource('');
      setNotice('Memory record saved with provenance metadata.');
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDelete = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/memory/${id}`, { method: 'DELETE' });
      await load();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Memory &amp; Knowledge System</h1>
        <p className="text-sm text-slate-500">
          4 structured memory layers with FTS5 search, provenance tracking, assumption separation, and secret-blocking guard.
        </p>
      </header>

      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="flex flex-wrap gap-1.5 rounded-2xl border border-white/80 bg-white/60 p-1">
          {(
            [
              ['', 'All'],
              ['personal', 'Personal'],
              ['business', 'Business'],
              ['operational', 'Operational'],
              ['knowledge', 'Knowledge'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val || 'all'}
              type="button"
              onClick={() => setCategory(val)}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium ${
                category === val ? 'bg-sky-600 text-white' : 'text-slate-600 hover:bg-white/80'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void load(category, query);
          }}
          className="flex gap-2"
        >
          <div className="relative flex-1 sm:w-64">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search memory (FTS5)…"
              className="w-full rounded-xl border border-white/90 bg-white/80 pl-8 pr-3 py-2 text-xs"
            />
          </div>
          <button type="submit" className="rounded-xl bg-white/80 border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-sky-50">
            Search
          </button>
        </form>
      </div>

      {error && (
        <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs text-rose-800">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">{notice}</div>
      )}

      <section className="glass-panel rounded-2xl p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-800">Add Structured Memory Record</h2>
        <form onSubmit={handleCreate} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <input required value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Title" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
          <input required value={newSource} onChange={(e) => setNewSource(e.target.value)} placeholder="Source (e.g. Owner instruction, primary URL)" className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
          <select value={newCat} onChange={(e) => setNewCat(e.target.value as MemoryCategory)} className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs">
            <option value="personal">Personal Memory</option>
            <option value="business">Business Memory</option>
            <option value="operational">Operational Memory</option>
            <option value="knowledge">Knowledge Memory</option>
          </select>
          <select value={newType} onChange={(e) => setNewType(e.target.value as StatementClassification)} className="rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs">
            <option value="fact">Fact</option>
            <option value="user_instruction">User instruction</option>
            <option value="assumption">Assumption</option>
            <option value="prediction">Prediction</option>
            <option value="recommendation">Recommendation</option>
          </select>
          <textarea required value={newContent} onChange={(e) => setNewContent(e.target.value)} placeholder="Memory content (credentials/API keys are automatically blocked)" rows={2} className="sm:col-span-2 rounded-xl border border-slate-200 bg-white/80 px-3 py-2 text-xs" />
          <button type="submit" className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-600 py-2 text-xs font-medium text-white hover:bg-sky-700">
            <Plus className="h-3.5 w-3.5" /> Store Memory Record
          </button>
        </form>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {records.map((m) => (
          <article key={m.id} className="glass-panel rounded-2xl p-4 space-y-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-sky-700">{m.category}</p>
                <h3 className="text-sm font-semibold text-slate-900">{m.title}</h3>
              </div>
              <div className="flex items-center gap-1.5">
                <StatusBadge status={m.verificationStatus} />
                {canDelete && (
                  <button
                    type="button"
                    aria-label={`Delete memory ${m.title}`}
                    onClick={() => void handleDelete(m.id)}
                    className="rounded-lg p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">{m.content}</p>
            <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[11px] text-slate-500">
              <span>Source: {m.source}</span>
              <span>Type: {m.statementType.replace(/_/g, ' ')}</span>
              <span>Confidence: {Math.round(m.confidence * 100)}%</span>
              <span>{formatDateTime(m.updatedAt)}</span>
            </div>
          </article>
        ))}
      </div>

      {documents.length > 0 && (
        <section className="glass-panel rounded-2xl p-5 space-y-2">
          <h2 className="text-sm font-semibold text-slate-800">Ingested External Documents (Untrusted)</h2>
          {documents.map((d) => (
            <div key={d.id} className="glass-card-subtle rounded-xl p-3 flex items-center justify-between text-xs">
              <span>{d.title}</span>
              <StatusBadge status={d.injection_flagged ? 'critical' : 'unverified'} label={d.injection_flagged ? 'Injection Flagged' : 'Untrusted'} />
            </div>
          ))}
        </section>
      )}
    </div>
  );
};
