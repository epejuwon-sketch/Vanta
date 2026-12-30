import React, { useEffect, useState, useCallback } from 'react';
import {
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
  Menu,
  X,
} from 'lucide-react';
import { apiRequest } from './lib/api';
import { VantaOrb } from './components/VantaOrb';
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
import type { PublicUser, TaskRecord } from '../shared/types';

type PageId =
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

const NAV_ITEMS: Array<{ id: PageId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'command', label: 'Command', icon: Sparkles },
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'scheduler', label: 'Scheduler', icon: CalendarClock },
  { id: 'caravan', label: 'CARAVAN', icon: Briefcase },
  { id: 'memory', label: 'Memory', icon: Database },
  { id: 'integrations', label: 'Integrations', icon: Plug },
  { id: 'control', label: 'Control', icon: ShieldAlert },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const App: React.FC = () => {
  const [authLoading, setAuthLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [authBypassed, setAuthBypassed] = useState(false);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [page, setPage] = useState<PageId>('command');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [reduceMotion, setReduceMotion] = useState(false);

  // Auth form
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
    } catch {
      // Handled gracefully if session expired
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
        if (res.user) await loadWorkspace();
      } catch {
        setAuthError(
          'Backend API is not connected yet. Host the Node.js server (src/server/index.ts) and route /api/v1/* to sign in.',
        );
      } finally {
        setAuthLoading(false);
      }
    })();
  }, [loadWorkspace]);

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
      await loadWorkspace();
    } catch (err) {
      setAuthError((err as Error).message);
    }
  };

  const handleLogout = async () => {
    await apiRequest('/auth/logout', { method: 'POST' });
    setUser(null);
    setOverview(null);
    setTasks([]);
  };

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <VantaOrb state="operational" label="Initialising VANTA…" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4 sm:p-6">
        <div className="glass-panel w-full max-w-md rounded-3xl p-7 sm:p-9 space-y-6">
          <div className="flex flex-col items-center text-center space-y-2">
            <VantaOrb state="operational" size="sm" />
            <h1 className="text-2xl font-semibold tracking-tight text-slate-900">VANTA</h1>
            <p className="text-xs text-slate-500">
              {needsSetup
                ? 'Initialise the owner account for this VANTA operating system.'
                : 'Sign in to access CARAVAN operations.'}
            </p>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-3.5 text-xs">
            {needsSetup && (
              <label className="block space-y-1">
                <span className="font-medium text-slate-700">Display Name</span>
                <input
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                  className="w-full rounded-xl border border-slate-200 bg-white/85 px-3.5 py-2.5 text-sm"
                />
              </label>
            )}
            <label className="block space-y-1">
              <span className="font-medium text-slate-700">Email</span>
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@caravan.example"
                className="w-full rounded-xl border border-slate-200 bg-white/85 px-3.5 py-2.5 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium text-slate-700">Password</span>
              <input
                required
                type="password"
                minLength={needsSetup ? 10 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={needsSetup ? 'At least 10 characters' : 'Password'}
                className="w-full rounded-xl border border-slate-200 bg-white/85 px-3.5 py-2.5 text-sm"
              />
            </label>

            {needsSetup && (
              <label className="flex items-start gap-2 rounded-xl border border-slate-200/80 bg-white/60 p-3 text-[11px] text-slate-600">
                <input
                  type="checkbox"
                  checked={isAdultAuthorizer}
                  onChange={(e) => setIsAdultAuthorizer(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  I confirm this account belongs to an authorised adult account holder permitted to approve legal,
                  financial, payment, and contractual actions where required.
                </span>
              </label>
            )}

            {authError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
                {authError}
              </div>
            )}

            <button
              type="submit"
              className="w-full rounded-xl bg-sky-600 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 transition-colors"
            >
              {needsSetup ? 'Create Owner Account' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const canManage = user.role === 'owner' || user.role === 'adult_authorizer' || user.isAdultAuthorizer;
  const killActive = overview?.killSwitch.active ?? false;
  const pendingApprovals = overview?.metrics.pendingApprovals ?? 0;

  return (
    <div className={`min-h-screen flex ${reduceMotion ? 'reduce-motion' : ''}`}>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-64 flex-col p-4 sticky top-0 h-screen">
        <div className="glass-panel flex-1 rounded-3xl p-4 flex flex-col justify-between">
          <div className="space-y-6">
            <div className="flex items-center gap-3 px-2 pt-1">
              <VantaOrb state={killActive ? 'stopped' : pendingApprovals > 0 ? 'approval' : 'operational'} size="sm" />
              <div>
                <p className="text-sm font-bold tracking-[0.16em] text-slate-900">VANTA</p>
                <p className="text-[11px] text-slate-500">CARAVAN OS</p>
              </div>
            </div>

            <nav className="space-y-1" aria-label="Main navigation">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = page === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPage(item.id)}
                    className={`w-full flex items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs font-medium transition-all ${
                      active
                        ? 'bg-sky-600 text-white shadow-sm shadow-sky-600/20'
                        : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'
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
            </nav>
          </div>

          <div className="space-y-2 border-t border-slate-200/60 pt-3 px-2">
            <div className="text-xs">
              <p className="font-semibold text-slate-800 truncate">{user.displayName}</p>
              <p className="text-[11px] text-slate-500 font-mono-tech">
                {authBypassed ? 'preview (no-auth)' : user.role}
              </p>
            </div>
            {!authBypassed && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs text-slate-600 hover:bg-rose-50 hover:text-rose-700 transition-colors"
              >
                <LogOut className="h-3.5 w-3.5" /> Sign Out
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile Header */}
        <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between px-4 py-3 glass-panel border-x-0 border-t-0">
          <div className="flex items-center gap-2.5">
            <VantaOrb state={killActive ? 'stopped' : pendingApprovals > 0 ? 'approval' : 'operational'} size="sm" />
            <span className="text-sm font-bold tracking-[0.14em] text-slate-900">VANTA</span>
          </div>
          <button
            type="button"
            aria-label="Toggle navigation menu"
            onClick={() => setMobileNavOpen((v) => !v)}
            className="rounded-xl border border-slate-200 bg-white/80 p-2 text-slate-700"
          >
            {mobileNavOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </header>

        {mobileNavOpen && (
          <nav className="lg:hidden px-4 py-3 glass-panel border-x-0 space-y-1 z-20" aria-label="Mobile navigation">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setPage(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium ${
                    page === item.id ? 'bg-sky-600 text-white' : 'text-slate-700'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
            {!authBypassed && (
              <button
                type="button"
                onClick={() => void handleLogout()}
                className="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-rose-700"
              >
                <LogOut className="h-4 w-4" /> Sign Out
              </button>
            )}
          </nav>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
          {authBypassed && (
            <div
              role="status"
              className="mb-5 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-4 py-2.5 text-xs text-amber-900"
            >
              <span className="font-semibold">No-Auth Cloudflare Preview:</span> Sign-in is temporarily disabled. Edge
              storage resets on cold starts — do not enter real secrets, and adult-only financial/legal actions stay
              blocked.
            </div>
          )}
          {page === 'command' && (
            <CommandPage
              killSwitchActive={killActive}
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
        </main>
      </div>
    </div>
  );
};
