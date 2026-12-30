import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  MessageSquarePlus,
  MessageSquare,
  PanelLeft,
  PanelLeftClose,
  ChevronDown,
  KeyRound,
  Trash2,
  Search,
  LayoutGrid,
  ArrowLeft,
  Sparkles,
  LayoutDashboard,
  Bot,
  Activity,
  CalendarClock,
  Briefcase,
  Database,
  Plug,
  ShieldAlert,
  Settings,
  LogOut,
  Moon,
  Sun,
  Brain,
} from 'lucide-react';
import { apiRequest } from './lib/api';
import { VantaOrb } from './components/VantaOrb';
import { ApiKeyModal, type ProviderKeyMeta } from './components/ApiKeyModal';
import { MemoryModal, readLocalMemories, writeLocalMemories } from './components/MemoryModal';
import {
  ChatPage,
  type ChatAssistantOption,
  type ChatAttachmentPayload,
  type ChatHudStats,
  type ChatMessageItem,
  type ChatToolStep,
} from './pages/ChatPage';
import { CommandPage } from './pages/CommandPage';
import { OverviewPage, type OverviewPayload } from './pages/OverviewPage';
import { AgentsPage } from './pages/AgentsPage';
import { ActivityPage } from './pages/ActivityPage';
import { SchedulerPage } from './pages/SchedulerPage';
import { CaravanPage } from './pages/CaravanPage';
import { MemoryPage } from './pages/MemoryPage';
import { IntegrationsPage } from './pages/IntegrationsPage';
import { ControlPage } from './pages/ControlPage';
import { SettingsPage } from './pages/SettingsPage';
import type { AIProviderId, AIProviderStatus, MemoryRecord, PublicUser, TaskRecord } from '../shared/types';

type PageId =
  | 'chat'
  | 'command'
  | 'overview'
  | 'agents'
  | 'activity'
  | 'scheduler'
  | 'caravan'
  | 'memory'
  | 'integrations'
  | 'control'
  | 'settings';

interface ChatConversationSummary {
  id: string;
  title: string;
  assistantId: string;
  providerId: string | null;
  model: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

const TOOL_NAV_ITEMS: Array<{ id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'caravan', label: 'CARAVAN', icon: Briefcase },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'scheduler', label: 'Scheduler', icon: CalendarClock },
  { id: 'memory', label: 'Memory', icon: Database },
  { id: 'integrations', label: 'Integrations', icon: Plug },
  { id: 'control', label: 'Control', icon: ShieldAlert },
  { id: 'command', label: 'Task Planner', icon: Sparkles },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const DEFAULT_ASSISTANTS: ChatAssistantOption[] = [
  { id: 'vanta', name: 'VANTA', badge: 'General AI' },
];

export const App: React.FC = () => {
  const [authLoading, setAuthLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authBypassed, setAuthBypassed] = useState(false);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [page, setPage] = useState<PageId>('chat');
  const [sidebarOpen, setSidebarOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : true));
  const [reduceMotion, setReduceMotion] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('vanta_theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    try {
      localStorage.setItem('vanta_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage failure
    }
  }, [darkMode]);

  // Full workspace state
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);

  // ChatGPT-style chat state
  const [providers, setProviders] = useState<AIProviderStatus[]>([]);
  const [providerKeyMeta, setProviderKeyMeta] = useState<ProviderKeyMeta[]>([]);
  const [masterKeyIsEphemeral, setMasterKeyIsEphemeral] = useState(false);
  const [assistants, setAssistants] = useState<ChatAssistantOption[]>(DEFAULT_ASSISTANTS);
  const [activeAssistantId, setActiveAssistantId] = useState('vanta');
  const [selectedProvider, setSelectedProvider] = useState<AIProviderId | null>(null);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [killSwitchActive, setKillSwitchActive] = useState(false);

  const [conversations, setConversations] = useState<ChatConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Menus & Modals
  const [apiKeyModalOpen, setApiKeyModalOpen] = useState(false);
  const [memoryModalOpen, setMemoryModalOpen] = useState(false);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [hud, setHud] = useState<ChatHudStats | null>(null);
  const [postgresConfigured, setPostgresConfigured] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [toolsExpanded, setToolsExpanded] = useState(false);

  // Auth form (only shown if server requires sign-in)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [isAdultAuthorizer, setIsAdultAuthorizer] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const loadWorkspace = useCallback(async () => {
    try {
      const [ov, t] = await Promise.all([
        apiRequest<OverviewPayload>('/overview'),
        apiRequest<{ tasks: TaskRecord[] }>('/tasks'),
      ]);
      setOverview(ov);
      setTasks(t.tasks);
      setKillSwitchActive(ov.killSwitch.active);
    } catch {
      // Ignored gracefully
    }
  }, []);

  const loadChatMeta = useCallback(async () => {
    try {
      const localBackup = readLocalMemories();
      const [meta, convRes, memRes] = await Promise.all([
        apiRequest<{
          providers: AIProviderStatus[];
          providerKeyMeta: ProviderKeyMeta[];
          assistants: ChatAssistantOption[];
          killSwitchActive: boolean;
          masterKeyIsEphemeral: boolean;
          postgresConfigured?: boolean;
          hud?: ChatHudStats;
        }>('/chat/meta'),
        apiRequest<{ conversations: ChatConversationSummary[] }>('/chat/conversations'),
        localBackup.length > 0
          ? apiRequest<{ memories?: MemoryRecord[]; records?: MemoryRecord[] }>('/chat/memory/sync', {
              method: 'POST',
              body: JSON.stringify({ memories: localBackup }),
            })
          : apiRequest<{ memories?: MemoryRecord[]; records?: MemoryRecord[] }>('/memory'),
      ]);
      setProviders(meta.providers);
      setProviderKeyMeta(meta.providerKeyMeta);
      setAssistants(meta.assistants.length ? meta.assistants : DEFAULT_ASSISTANTS);
      setKillSwitchActive(meta.killSwitchActive);
      setMasterKeyIsEphemeral(meta.masterKeyIsEphemeral);
      setPostgresConfigured(Boolean(meta.postgresConfigured));
      if (meta.hud) setHud(meta.hud);
      setConversations(convRes.conversations);
      const loadedMemories = Array.isArray(memRes.memories)
        ? memRes.memories
        : Array.isArray(memRes.records)
          ? memRes.records
          : [];
      setMemories(loadedMemories);
      if (loadedMemories.length > 0) writeLocalMemories(loadedMemories);
    } catch {
      // Degrade quietly if unavailable
    }
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const res = await apiRequest<{
          needsInitialSetup: boolean;
          authenticated: boolean;
          authBypassed?: boolean;
          user: PublicUser | null;
        }>('/auth/status');
        setNeedsSetup(res.needsInitialSetup);
        setAuthBypassed(Boolean(res.authBypassed));
        setUser(res.user);
        if (res.user) {
          await Promise.all([loadChatMeta(), loadWorkspace()]);
        }
      } catch {
        setAuthError('Unable to reach the VANTA backend right now. Please refresh in a moment.');
      } finally {
        setAuthLoading(false);
      }
    })();
  }, [loadChatMeta, loadWorkspace]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint = needsSetup ? '/auth/setup' : '/auth/login';
      const payload = needsSetup ? { email, password, displayName, isAdultAuthorizer } : { email, password };
      const res = await apiRequest<{ user: PublicUser }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setUser(res.user);
      setNeedsSetup(false);
      setPassword('');
      await Promise.all([loadChatMeta(), loadWorkspace()]);
    } catch (err) {
      setAuthError((err as Error).message);
    }
  };

  const handleLogout = async () => {
    await apiRequest('/auth/logout', { method: 'POST' });
    setUser(null);
    setOverview(null);
    setTasks([]);
    setConversations([]);
    setMessages([]);
    setActiveConvId(null);
  };

  const openConversation = async (id: string) => {
    setPage('chat');
    setToolsExpanded(false);
    setActiveConvId(id);
    setChatError(null);
    setLoadingMessages(true);
    if (window.innerWidth < 1024) setSidebarOpen(false);
    try {
      const res = await apiRequest<{ conversation: ChatConversationSummary; messages: ChatMessageItem[] }>(
        `/chat/conversations/${id}`,
      );
      setMessages(res.messages);
      setActiveAssistantId(res.conversation.assistantId || 'vanta');
    } catch (err) {
      setChatError((err as Error).message);
    } finally {
      setLoadingMessages(false);
    }
  };

  const startNewChat = () => {
    setPage('chat');
    setToolsExpanded(false);
    setActiveConvId(null);
    setMessages([]);
    setChatError(null);
    if (window.innerWidth < 1024) setSidebarOpen(false);
  };

  const deleteConversation = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await apiRequest(`/chat/conversations/${id}`, { method: 'DELETE' });
      setConversations((prev) => prev.filter((c) => c.id !== id));
      if (activeConvId === id) {
        setActiveConvId(null);
        setMessages([]);
      }
    } catch {
      // ignore
    }
  };

  const sendMessage = async (
    text: string,
    options?: { attachments?: ChatAttachmentPayload[]; webSearch?: boolean | 'auto' },
  ): Promise<{ reply?: string; error?: string; toolSteps?: ChatToolStep[] }> => {
    setSending(true);
    setChatError(null);
    const displayText =
      text.trim() ||
      (options?.attachments?.length
        ? `Analyze attached file${options.attachments.length > 1 ? 's' : ''}`
        : '');
    const optimisticAttachments = options?.attachments?.map((a) => ({
      name: a.name,
      mimeType: a.mimeType,
      sizeBytes: a.sizeBytes,
      kind: (a.mimeType.startsWith('image/')
        ? 'image'
        : a.mimeType.startsWith('audio/')
          ? 'audio'
          : a.mimeType.startsWith('video/')
            ? 'video'
            : 'file') as 'image' | 'audio' | 'video' | 'file',
      previewDataUrl: a.previewDataUrl ?? null,
    }));
    const optimisticUserMsg: ChatMessageItem = {
      id: `tmp-${Date.now()}`,
      conversationId: activeConvId ?? 'pending',
      role: 'user',
      content: displayText,
      assistantId: activeAssistantId,
      providerId: null,
      model: null,
      latencyMs: null,
      needsApiKey: false,
      attachments: optimisticAttachments,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);

    try {
      let convId = activeConvId;
      if (!convId) {
        const created = await apiRequest<{ conversation: ChatConversationSummary }>('/chat/conversations', {
          method: 'POST',
          body: JSON.stringify({
            title: 'New chat',
            assistantId: activeAssistantId,
            providerId: selectedProvider,
            model: selectedModel,
          }),
        });
        convId = created.conversation.id;
        setActiveConvId(convId);
        setConversations((prev) => [created.conversation, ...prev]);
      }

      const res = await apiRequest<{
        conversationTitle: string;
        userMessage: ChatMessageItem;
        assistantMessage: ChatMessageItem;
        needsApiKey: boolean;
        savedMemory?: { id: string; title: string; content: string; category: string } | null;
        toolSteps?: ChatToolStep[];
      }>(`/chat/conversations/${convId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content: displayText,
          assistantId: activeAssistantId,
          providerId: selectedProvider ?? undefined,
          model: selectedModel ?? undefined,
          attachments: options?.attachments?.map((a) => ({
            name: a.name,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            base64Data: a.base64Data,
          })),
          webSearch: options?.webSearch ?? 'auto',
        }),
      });

      const assistantWithMem: ChatMessageItem = res.savedMemory
        ? { ...res.assistantMessage, savedMemoryTitle: res.savedMemory.title }
        : res.assistantMessage;

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUserMsg.id),
        res.userMessage,
        assistantWithMem,
      ]);
      setConversations((prev) =>
        prev
          .map((c) =>
            c.id === convId ? { ...c, title: res.conversationTitle, updatedAt: new Date().toISOString() } : c,
          )
          .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')),
      );
      if (res.savedMemory || (res.toolSteps && res.toolSteps.length > 0)) {
        void loadChatMeta();
      }
      return { reply: res.assistantMessage.content, toolSteps: res.toolSteps ?? [] };
    } catch (err) {
      const msg = (err as Error).message;
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
      setChatError(msg);
      return { error: msg };
    } finally {
      setSending(false);
    }
  };

  const handleGenerateImage = async (prompt: string) => {
    setSending(true);
    setChatError(null);
    const optimisticUserMsg: ChatMessageItem = {
      id: `tmp-img-${Date.now()}`,
      conversationId: activeConvId ?? 'pending',
      role: 'user',
      content: `Generate an image: ${prompt}`,
      assistantId: activeAssistantId,
      providerId: null,
      model: null,
      latencyMs: null,
      needsApiKey: false,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUserMsg]);

    try {
      let convId = activeConvId;
      if (!convId) {
        const created = await apiRequest<{ conversation: ChatConversationSummary }>('/chat/conversations', {
          method: 'POST',
          body: JSON.stringify({
            title: 'New chat',
            assistantId: activeAssistantId,
            providerId: selectedProvider,
            model: selectedModel,
          }),
        });
        convId = created.conversation.id;
        setActiveConvId(convId);
        setConversations((prev) => [created.conversation, ...prev]);
      }

      const res = await apiRequest<{
        conversationTitle: string;
        userMessage: ChatMessageItem;
        assistantMessage: ChatMessageItem;
      }>('/chat/media/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt, conversationId: convId }),
      });

      setMessages((prev) => [
        ...prev.filter((m) => m.id !== optimisticUserMsg.id),
        res.userMessage,
        res.assistantMessage,
      ]);
      setConversations((prev) =>
        prev
          .map((c) =>
            c.id === convId ? { ...c, title: res.conversationTitle, updatedAt: new Date().toISOString() } : c,
          )
          .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')),
      );
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== optimisticUserMsg.id));
      setChatError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const liveProviders = useMemo(
    () => providers.filter((p) => p.id !== 'local_rule_planner' && p.configured),
    [providers],
  );
  const hasLiveAi = liveProviders.length > 0;
  const activeProviderObj =
    (selectedProvider ? providers.find((p) => p.id === selectedProvider) : null) ?? liveProviders[0] ?? null;
  const activeAssistant = assistants.find((a) => a.id === activeAssistantId) ?? { id: 'vanta', name: 'VANTA', badge: 'General AI' };
  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => c.title.toLowerCase().includes(q));
  }, [conversations, searchQuery]);

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <VantaOrb state="operational" label="Opening VANTA…" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 sm:p-6">
        <div className="glass-panel w-full max-w-md rounded-3xl p-7 sm:p-9 space-y-6">
          <div className="flex flex-col items-center text-center space-y-2">
            <VantaOrb state="operational" size="sm" />
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-white">VANTA</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {needsSetup ? 'Create your owner account to get started.' : 'Sign in to continue.'}
            </p>
          </div>
          <form onSubmit={handleAuthSubmit} className="space-y-3.5 text-xs">
            {needsSetup && (
              <label className="block space-y-1">
                <span className="font-medium text-slate-700 dark:text-slate-300">Name</span>
                <input
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white/85 dark:bg-slate-800 px-3.5 py-2.5 text-sm"
                />
              </label>
            )}
            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Email</span>
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white/85 dark:bg-slate-800 px-3.5 py-2.5 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-slate-700 dark:text-slate-300">Password</span>
              <input
                required
                type="password"
                minLength={needsSetup ? 10 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={needsSetup ? 'At least 10 characters' : 'Password'}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white/85 dark:bg-slate-800 px-3.5 py-2.5 text-sm"
              />
            </label>
            {needsSetup && (
              <label className="flex items-start gap-2 rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white/60 dark:bg-slate-800/60 p-3 text-[11px] text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={isAdultAuthorizer}
                  onChange={(e) => setIsAdultAuthorizer(e.target.checked)}
                  className="mt-0.5"
                />
                <span>Authorised adult account holder (optional for legal/financial approvals).</span>
              </label>
            )}
            {authError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                {authError}
              </div>
            )}
            <button
              type="submit"
              className="w-full rounded-xl bg-slate-900 dark:bg-sky-500 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 dark:hover:bg-sky-400 transition-colors"
            >
              {needsSetup ? 'Get Started' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const canManage = user.role === 'owner' || user.role === 'adult_authorizer' || user.isAdultAuthorizer;
  const pendingApprovals = overview?.metrics.pendingApprovals ?? 0;

  return (
    <div className={`flex h-screen overflow-hidden ${reduceMotion ? 'reduce-motion' : ''}`}>
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/25 dark:bg-black/50 backdrop-blur-[2px] lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Clean ChatGPT-style Left Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-72 shrink-0 flex-col border-r border-slate-200/70 dark:border-slate-800 bg-white/82 dark:bg-slate-950/88 backdrop-blur-xl transition-transform duration-200 lg:static ${
          sidebarOpen ? 'translate-x-0 lg:flex' : '-translate-x-full lg:hidden'
        }`}
      >
        {/* Brand + Collapse */}
        <div className="flex items-center justify-between px-4 pt-4 pb-3">
          <button
            type="button"
            onClick={startNewChat}
            className="flex items-center gap-2.5 rounded-xl px-1 py-0.5 hover:opacity-80 transition-opacity"
          >
            <img src="/vanta-logo.png" alt="VANTA" className="h-7 w-7 rounded-full object-cover shadow-sm" />
            <span className="text-sm font-bold tracking-[0.14em] text-slate-900 dark:text-white">VANTA</span>
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Hide sidebar"
            className="rounded-xl p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        </div>

        {/* New Chat Button */}
        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={startNewChat}
            className="flex w-full items-center gap-2.5 rounded-2xl bg-slate-900 dark:bg-sky-500 px-3.5 py-2.5 text-xs font-semibold text-white shadow-sm hover:bg-slate-800 dark:hover:bg-sky-400 transition-colors"
          >
            <MessageSquarePlus className="h-4 w-4" />
            <span>New chat</span>
          </button>
        </div>

        {/* Search & Conversations OR Tools List */}
        <div className="flex-1 overflow-y-auto px-3 py-2 space-y-2">
          {!toolsExpanded ? (
            <>
              {conversations.length > 3 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search chats…"
                    className="w-full rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white/75 dark:bg-slate-900 py-2 pl-8 pr-3 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-sky-400"
                  />
                </div>
              )}

              {filteredConversations.length === 0 ? (
                <p className="px-2 pt-3 text-[11.5px] text-slate-400">
                  {conversations.length === 0 ? 'Your conversations will appear here.' : 'No matching chats.'}
                </p>
              ) : (
                <div className="space-y-0.5">
                  <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Chats
                  </p>
                  {filteredConversations.map((c) => {
                    const active = page === 'chat' && activeConvId === c.id;
                    return (
                      <div
                        key={c.id}
                        onClick={() => void openConversation(c.id)}
                        className={`group flex cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs transition-colors ${
                          active
                            ? 'bg-sky-100/80 dark:bg-sky-900/50 font-medium text-sky-950 dark:text-sky-200'
                            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/80'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <MessageSquare className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span className="truncate">{c.title}</span>
                        </span>
                        <button
                          type="button"
                          aria-label="Delete chat"
                          onClick={(e) => void deleteConversation(c.id, e)}
                          className="shrink-0 rounded-md p-1 text-slate-400 opacity-0 hover:bg-rose-100 dark:hover:bg-rose-950 hover:text-rose-600 dark:hover:text-rose-400 group-hover:opacity-100 transition-all"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-1">
              <button
                type="button"
                onClick={() => {
                  setToolsExpanded(false);
                  setPage('chat');
                }}
                className="mb-2 flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-medium text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-slate-800 transition-colors"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Chat
              </button>
              <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                CARAVAN Workspace Tools
              </p>
              {TOOL_NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setPage(item.id);
                      if (window.innerWidth < 1024) setSidebarOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-xs font-medium transition-colors ${
                      active
                        ? 'bg-sky-600 text-white'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/80'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </span>
                    {item.id === 'control' && pendingApprovals > 0 && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                          active ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {pendingApprovals}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Minimal Footer: Memory + AI Key + Tools Toggle */}
        <div className="border-t border-slate-200/70 dark:border-slate-800 p-3 space-y-1.5">
          <button
            type="button"
            onClick={() => setMemoryModalOpen(true)}
            className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <Brain className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
              Memory
            </span>
            <span className="rounded-full bg-slate-200/70 dark:bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
              {memories.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setApiKeyModalOpen(true)}
            className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
              hasLiveAi
                ? 'bg-emerald-50/90 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100/80 dark:hover:bg-emerald-900/60'
                : 'bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${hasLiveAi ? 'bg-emerald-500' : 'bg-sky-500'}`} />
              {hasLiveAi ? `${activeProviderObj?.label ?? 'AI'} connected` : 'Add AI Key'}
            </span>
            <KeyRound className="h-3.5 w-3.5 opacity-75" />
          </button>

          <button
            type="button"
            onClick={() => setToolsExpanded((v) => !v)}
            className="flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <LayoutGrid className="h-3.5 w-3.5" />
              {toolsExpanded ? 'Show Chats' : 'Workspace Tools'}
            </span>
          </button>

          {!authBypassed && (
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="flex w-full items-center gap-2 rounded-xl px-3 py-1.5 text-xs text-slate-500 dark:text-slate-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 hover:text-rose-700 dark:hover:text-rose-300 transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign out
            </button>
          )}
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Ultra-minimal ChatGPT-style Top Bar */}
        <header className="relative z-20 flex h-14 shrink-0 items-center justify-between border-b border-slate-200/50 dark:border-slate-800/80 bg-white/55 dark:bg-slate-950/60 px-3 sm:px-5 backdrop-blur-md">
          <div className="flex items-center gap-2">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open sidebar"
                className="rounded-xl p-2 text-slate-600 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white transition-colors"
              >
                <PanelLeft className="h-4 w-4" />
              </button>
            )}

            {page === 'chat' ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setModelMenuOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-2xl px-3 py-1.5 text-sm font-semibold text-slate-800 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800 transition-colors"
                >
                  <span>{activeAssistant.name}</span>
                  {hasLiveAi && activeProviderObj && (
                    <span className="hidden sm:inline text-xs font-normal text-slate-500 dark:text-slate-400">
                      · {selectedModel || activeProviderObj.availableModels[0] || ''}
                    </span>
                  )}
                  <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                </button>

                {modelMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setModelMenuOpen(false)} />
                    <div className="absolute left-0 top-full z-20 mt-1.5 w-72 rounded-2xl border border-white/90 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-2 shadow-xl shadow-slate-900/10 backdrop-blur-xl">
                      <p className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Assistant
                      </p>
                      <div className="max-h-52 overflow-y-auto space-y-0.5">
                        {assistants.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            onClick={() => {
                              setActiveAssistantId(a.id);
                              setModelMenuOpen(false);
                            }}
                            className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs ${
                              a.id === activeAssistantId
                                ? 'bg-sky-50 dark:bg-sky-900/50 font-semibold text-sky-800 dark:text-sky-300'
                                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            <span>{a.name}</span>
                            <span className="text-[10px] text-slate-400">{a.badge}</span>
                          </button>
                        ))}
                      </div>

                      {hasLiveAi && (
                        <>
                          <div className="my-1.5 border-t border-slate-100 dark:border-slate-800" />
                          <p className="px-2.5 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                            Model
                          </p>
                          <div className="space-y-0.5">
                            {liveProviders.flatMap((p) =>
                              p.availableModels.map((m) => {
                                const isSel =
                                  (selectedProvider ?? activeProviderObj?.id) === p.id &&
                                  (selectedModel ?? activeProviderObj?.availableModels[0] ?? '') === m;
                                return (
                                  <button
                                    key={`${p.id}:${m}`}
                                    type="button"
                                    onClick={() => {
                                      setSelectedProvider(p.id);
                                      setSelectedModel(m);
                                      setModelMenuOpen(false);
                                    }}
                                    className={`flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-left text-xs ${
                                      isSel
                                        ? 'bg-slate-900 dark:bg-sky-500 font-medium text-white'
                                        : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    }`}
                                  >
                                    <span className="truncate font-mono">{m}</span>
                                    <span className={`text-[10px] ${isSel ? 'text-white/80' : 'text-slate-400'}`}>
                                      {p.label.split(' ')[0]}
                                    </span>
                                  </button>
                                );
                              }),
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPage('chat');
                    setToolsExpanded(false);
                  }}
                  className="inline-flex items-center gap-1 rounded-xl px-2 py-1 text-xs font-medium text-sky-700 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-slate-800"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  Chat
                </button>
                <span className="text-sm font-semibold text-slate-800 dark:text-white capitalize">{page}</span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              title={darkMode ? 'Light mode' : 'Dark mode'}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-200/70 dark:border-slate-700 bg-white/80 dark:bg-slate-900 text-slate-600 dark:text-amber-300 shadow-sm hover:bg-white dark:hover:bg-slate-800 transition-colors"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => setApiKeyModalOpen(true)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold shadow-sm transition-colors ${
                hasLiveAi
                  ? 'border border-emerald-200 dark:border-emerald-800 bg-white/85 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-900/60'
                  : 'bg-slate-900 dark:bg-sky-500 text-white hover:bg-slate-800 dark:hover:bg-sky-400'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>{hasLiveAi ? activeProviderObj?.label.split(' ')[0] ?? 'AI Key' : 'Add AI Key'}</span>
            </button>
          </div>
        </header>

        {/* Active Page Body */}
        {page === 'chat' ? (
          <main className="min-h-0 flex-1">
            <ChatPage
              messages={messages}
              loadingMessages={loadingMessages}
              sending={sending}
              error={chatError}
              hasLiveAi={hasLiveAi}
              activeAssistantId={activeAssistantId}
              assistants={assistants}
              killSwitchActive={killSwitchActive}
              memoryCount={memories.length}
              hud={hud}
              onSelectAssistant={(id) => setActiveAssistantId(id)}
              onSend={sendMessage}
              onGenerateImage={handleGenerateImage}
              onOpenApiKeyModal={() => setApiKeyModalOpen(true)}
              onOpenMemoryModal={() => setMemoryModalOpen(true)}
              onClearError={() => setChatError(null)}
            />
          </main>
        ) : (
          <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8 pb-24">
            <div className="mx-auto max-w-6xl">
              {page === 'command' && (
                <CommandPage
                  killSwitchActive={killSwitchActive}
                  pendingApprovals={pendingApprovals}
                  recentTasks={tasks}
                  onRefresh={() => void loadWorkspace()}
                  onNavigate={(p) => setPage(p as PageId)}
                />
              )}
              {page === 'overview' && <OverviewPage data={overview} onNavigate={(p) => setPage(p as PageId)} />}
              {page === 'agents' && <AgentsPage />}
              {page === 'activity' && <ActivityPage tasks={tasks} />}
              {page === 'scheduler' && <SchedulerPage canManage={canManage || authBypassed} />}
              {page === 'caravan' && <CaravanPage />}
              {page === 'memory' && <MemoryPage canDelete={canManage || authBypassed} />}
              {page === 'integrations' && <IntegrationsPage canManage={canManage || authBypassed} />}
              {page === 'control' && <ControlPage onRefreshGlobal={() => void loadWorkspace()} />}
              {page === 'settings' && <SettingsPage onReduceMotionChange={setReduceMotion} />}
            </div>
          </main>
        )}
      </div>

      {/* Elevated Floating Chat Bubble when browsing Workspace Tools */}
      {page !== 'chat' && (
        <button
          type="button"
          onClick={() => {
            setPage('chat');
            setToolsExpanded(false);
          }}
          aria-label="Open VANTA Chat"
          className="fixed bottom-10 right-5 sm:bottom-12 sm:right-7 z-40 flex h-13 w-13 items-center justify-center rounded-full bg-slate-900 dark:bg-sky-500 text-white shadow-xl shadow-slate-900/25 ring-2 ring-white/80 dark:ring-slate-900 hover:bg-slate-800 dark:hover:bg-sky-400 hover:scale-105 active:scale-95 transition-all"
        >
          <MessageSquare className="h-5 w-5" />
        </button>
      )}

      {/* Simple 1-Click Persistent Memory Modal */}
      <MemoryModal
        open={memoryModalOpen}
        onClose={() => setMemoryModalOpen(false)}
        memories={memories}
        postgresConfigured={postgresConfigured}
        onChanged={(next) => setMemories(next)}
      />

      {/* Simple 1-Click AI Key Modal */}
      <ApiKeyModal
        open={apiKeyModalOpen}
        onClose={() => setApiKeyModalOpen(false)}
        providers={providers}
        providerKeyMeta={providerKeyMeta}
        masterKeyIsEphemeral={masterKeyIsEphemeral}
        onUpdated={(nextProviders, nextMeta, newlySavedProvider) => {
          setProviders(nextProviders);
          setProviderKeyMeta(nextMeta);
          if (newlySavedProvider) {
            setSelectedProvider(newlySavedProvider);
            const p = nextProviders.find((x) => x.id === newlySavedProvider);
            if (p) setSelectedModel(p.availableModels[0] ?? '');
          }
        }}
      />
    </div>
  );
};
