import React from 'react';

const STYLE_MAP: Record<string, string> = {
  operational: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  healthy: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  completed: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  verified: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  approved: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  allowed: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  success: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  active: 'bg-sky-50/90 text-sky-700 border-sky-200/80',
  running: 'bg-sky-50/90 text-sky-700 border-sky-200/80',
  queued: 'bg-sky-50/90 text-sky-700 border-sky-200/80',
  partially_operational: 'bg-cyan-50/90 text-cyan-700 border-cyan-200/80',
  idle: 'bg-slate-100/90 text-slate-600 border-slate-200/80',
  planned: 'bg-indigo-50/90 text-indigo-700 border-indigo-200/80',
  draft: 'bg-slate-100/90 text-slate-600 border-slate-200/80',
  awaiting_configuration: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
  awaiting_approval: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
  pending: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
  pre_launch: 'bg-sky-50/90 text-sky-800 border-sky-200/80',
  assumption: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
  unverified: 'bg-slate-100/90 text-slate-600 border-slate-200/80',
  unavailable: 'bg-slate-100/90 text-slate-500 border-slate-300/70',
  disconnected: 'bg-slate-100/90 text-slate-500 border-slate-300/70',
  not_configured: 'bg-slate-100/90 text-slate-600 border-slate-200/80',
  unknown: 'bg-slate-100/90 text-slate-500 border-slate-200/80',
  paused: 'bg-amber-50/90 text-amber-700 border-amber-200/80',
  blocked: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  denied: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  failed: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  rejected: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  stopped: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  critical: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  cancelled: 'bg-slate-100/90 text-slate-500 border-slate-200/80',
  opted_out: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  high: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
  medium: 'bg-sky-50/90 text-sky-700 border-sky-200/80',
  low: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  online: 'bg-emerald-50/90 text-emerald-700 border-emerald-200/80',
  draining: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
  offline: 'bg-slate-100/90 text-slate-600 border-slate-300/70',
  claimed: 'bg-sky-50/90 text-sky-700 border-sky-200/80',
  skipped_misfire: 'bg-amber-50/90 text-amber-800 border-amber-200/80',
  blocked_policy: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  blocked_kill_switch: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
  dead_letter: 'bg-rose-50/90 text-rose-700 border-rose-200/80',
};

const LABEL_OVERRIDE: Record<string, string> = {
  awaiting_configuration: 'Awaiting configuration',
  awaiting_approval: 'Awaiting approval',
  partially_operational: 'Partially operational',
  not_configured: 'Not configured',
  pre_launch: 'Pre-launch',
  opted_out: 'Opted out',
  dead_letter: 'Dead letter',
  skipped_misfire: 'Skipped misfire',
  blocked_policy: 'Blocked by policy',
  blocked_kill_switch: 'Blocked (kill switch)',
};

export const StatusBadge: React.FC<{ status: string; label?: string; className?: string }> = ({
  status,
  label,
  className = '',
}) => {
  const key = status.toLowerCase();
  const styles = STYLE_MAP[key] ?? 'bg-slate-100/90 text-slate-600 border-slate-200/80';
  const text = label ?? LABEL_OVERRIDE[key] ?? key.replace(/_/g, ' ');
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize tracking-wide whitespace-nowrap ${styles} ${className}`}
    >
      {text}
    </span>
  );
};
