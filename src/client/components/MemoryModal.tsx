import React, { useEffect, useState } from 'react';
import { X, Brain, Plus, Trash2, Search, Loader2, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { MemoryCategory, MemoryRecord } from '../../shared/types';

export interface SavedLocalMemory {
  category: MemoryCategory;
  title: string;
  content: string;
}

export const MEMORY_MIRROR_KEY = 'vanta_memories_v1';

export function readLocalMemories(): SavedLocalMemory[] {
  try {
    const raw = localStorage.getItem(MEMORY_MIRROR_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is SavedLocalMemory =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof (m as SavedLocalMemory).content === 'string' &&
          (m as SavedLocalMemory).content.trim().length >= 3,
      )
      .slice(0, 100);
  } catch {
    return [];
  }
}

export function writeLocalMemories(records: Array<{ category: MemoryCategory; title: string; content: string; source?: string }>): void {
  try {
    // Only mirror non-secret user chat memories so they survive free-tier cold restarts.
    const compact: SavedLocalMemory[] = records
      .filter((r) => !r.source || r.source.startsWith('chat_') || r.category === 'personal' || r.category === 'business')
      .slice(0, 100)
      .map((r) => ({ category: r.category, title: r.title.slice(0, 100), content: r.content.slice(0, 1200) }));
    localStorage.setItem(MEMORY_MIRROR_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage errors
  }
}

interface MemoryModalProps {
  open: boolean;
  onClose: () => void;
  memories: MemoryRecord[];
  postgresConfigured: boolean;
  onChanged: (next: MemoryRecord[]) => void;
}

export const MemoryModal: React.FC<MemoryModalProps> = ({
  open,
  onClose,
  memories,
  postgresConfigured,
  onChanged,
}) => {
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<'personal' | 'business'>('personal');
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  if (!open) return null;

  const filtered = search.trim()
    ? memories.filter(
        (m) =>
          m.title.toLowerCase().includes(search.toLowerCase()) ||
          m.content.toLowerCase().includes(search.toLowerCase()) ||
          m.category.toLowerCase().includes(search.toLowerCase()),
      )
    : memories;

  const addMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = content.trim();
    if (text.length < 3) {
      setError('Write a short fact or preference (at least 3 characters).');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiRequest('/memory', {
        method: 'POST',
        body: JSON.stringify({
          category,
          title: text.slice(0, 64) + (text.length > 64 ? '…' : ''),
          content: text,
          statementType: 'user_instruction',
          source: 'chat_memory_modal',
          confidence: 0.95,
          verificationStatus: 'unverified',
          permissions: 'owner',
          tags: ['chat-memory'],
        }),
      });
      const res = await apiRequest<{ memories?: MemoryRecord[]; records?: MemoryRecord[] }>('/memory');
      const next = Array.isArray(res.memories) ? res.memories : Array.isArray(res.records) ? res.records : [];
      writeLocalMemories(next);
      onChanged(next);
      setContent('');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const removeMemory = async (id: string) => {
    setDeletingId(id);
    setError(null);
    try {
      await apiRequest(`/memory/${id}`, { method: 'DELETE' });
      const res = await apiRequest<{ memories?: MemoryRecord[]; records?: MemoryRecord[] }>('/memory');
      const next = Array.isArray(res.memories) ? res.memories : Array.isArray(res.records) ? res.records : [];
      writeLocalMemories(next);
      onChanged(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Persistent Memory"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-3xl border border-white/80 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 p-6 shadow-2xl shadow-slate-900/15 backdrop-blur-xl space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-sky-100 dark:bg-sky-900/50 text-sky-700 dark:text-sky-300">
              <Brain className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">Persistent Memory</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                VANTA remembers these facts across every chat. You can also say &ldquo;Remember that…&rdquo; directly in chat.
              </p>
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

        {/* Add Memory Form */}
        <form onSubmit={(e) => void addMemory(e)} className="space-y-2.5">
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setCategory('personal')}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                category === 'personal'
                  ? 'bg-slate-900 dark:bg-sky-500 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              Personal
            </button>
            <button
              type="button"
              onClick={() => setCategory('business')}
              className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                category === 'business'
                  ? 'bg-slate-900 dark:bg-sky-500 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              CARAVAN / Business
            </button>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={
                category === 'personal'
                  ? 'e.g. Always reply in short bullet points'
                  : 'e.g. CARAVAN targets Nigerian students & founders'
              }
              className="flex-1 min-w-0 rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 outline-none focus:border-sky-400"
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-2xl bg-slate-900 dark:bg-sky-500 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-sky-400 disabled:opacity-50 transition-colors"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              Save
            </button>
          </div>
          {error && (
            <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
              {error}
            </p>
          )}
        </form>

        {/* Search */}
        {memories.length > 4 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search memories…"
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 py-2 pl-8 pr-3 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-sky-400"
            />
          </div>
        )}

        {/* List */}
        <div className="min-h-0 flex-1 overflow-y-auto space-y-2 pr-1">
          {filtered.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-slate-200 dark:border-slate-700 p-6 text-center text-xs text-slate-400">
              {memories.length === 0
                ? 'No saved memories yet. Add one above or say "Remember that..." in chat.'
                : 'No memories match your search.'}
            </p>
          ) : (
            filtered.map((m) => (
              <div
                key={m.id}
                className="flex items-start justify-between gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-50/80 dark:bg-slate-800/60 p-3"
              >
                <div className="min-w-0 space-y-1">
                  <span className="inline-block rounded-full bg-sky-100 dark:bg-sky-900/50 px-2 py-0.5 text-[10px] font-medium capitalize text-sky-700 dark:text-sky-300">
                    {m.category}
                  </span>
                  <p className="text-xs leading-relaxed text-slate-800 dark:text-slate-100 break-words">{m.content}</p>
                </div>
                <button
                  type="button"
                  disabled={deletingId === m.id}
                  onClick={() => void removeMemory(m.id)}
                  aria-label="Delete memory"
                  className="shrink-0 rounded-xl p-1.5 text-slate-400 hover:bg-rose-100 dark:hover:bg-rose-950/60 hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-40 transition-colors"
                >
                  {deletingId === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                </button>
              </div>
            ))
          )}
        </div>

        <div className="flex items-start gap-2 rounded-2xl bg-slate-50 dark:bg-slate-800/70 px-3 py-2 text-[11px] text-slate-500 dark:text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-600 dark:text-sky-400" />
          <span>
            Secrets/API keys are automatically blocked from memory.
            {postgresConfigured
              ? ' Synced to PostgreSQL database.'
              : ' Mirrored safely in this browser so your memories survive free-tier restarts.'}
          </span>
        </div>
      </div>
    </div>
  );
};
