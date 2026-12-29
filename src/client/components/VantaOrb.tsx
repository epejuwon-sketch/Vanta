import React from 'react';

interface VantaOrbProps {
  state: 'operational' | 'busy' | 'stopped' | 'approval';
  size?: 'sm' | 'lg';
  label?: string;
}

export const VantaOrb: React.FC<VantaOrbProps> = ({ state, size = 'lg', label }) => {
  const outer = size === 'lg' ? 'h-44 w-44 sm:h-52 sm:w-52' : 'h-10 w-10';
  const core = size === 'lg' ? 'h-28 w-28 sm:h-34 sm:w-34' : 'h-7 w-7';

  const orbClass =
    state === 'stopped'
      ? 'vanta-orb-stopped'
      : state === 'approval'
        ? 'vanta-orb-approval'
        : 'vanta-orb-core';

  const stateText =
    label ??
    (state === 'stopped'
      ? 'Emergency Stop Active'
      : state === 'approval'
        ? 'Approval Pending'
        : state === 'busy'
          ? 'Executing Workflow'
          : 'Core Online');

  return (
    <div className="flex flex-col items-center gap-3 select-none" role="status" aria-label={`VANTA orb status: ${stateText}`}>
      <div className={`relative flex items-center justify-center ${outer}`}>
        {/* Outer soft icy halo */}
        <div
          className={`absolute inset-0 rounded-full border ${
            state === 'stopped'
              ? 'border-rose-300/60 bg-rose-200/15'
              : 'border-sky-200/75 bg-sky-100/20'
          } backdrop-blur-sm`}
        />
        {/* Rotating orbital ring */}
        {size === 'lg' && (
          <div
            className="vanta-orb-ring absolute inset-2.5 rounded-full"
            style={{
              background:
                state === 'stopped'
                  ? 'conic-gradient(from 0deg, transparent 0%, rgba(225,29,72,0.4) 22%, transparent 46%)'
                  : 'conic-gradient(from 0deg, transparent 0%, rgba(56,189,248,0.58) 25%, rgba(255,255,255,0.85) 35%, transparent 55%)',
              mask: 'radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1px))',
              WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 2px), #000 calc(100% - 1px))',
            }}
          />
        )}
        {/* Main luminous sphere */}
        <div className={`relative flex items-center justify-center rounded-full ${core} ${orbClass} transition-all duration-500`}>
          <div className="h-[58%] w-[58%] rounded-full bg-white/30 blur-md" />
          {size === 'lg' && (
            <span className="absolute text-[10px] font-semibold tracking-[0.28em] text-slate-800/80 uppercase">
              VANTA
            </span>
          )}
        </div>
      </div>
      {size === 'lg' && (
        <div className="inline-flex items-center gap-2 rounded-full border border-white/80 bg-white/65 px-3.5 py-1 text-xs font-medium text-slate-700 shadow-sm backdrop-blur-md">
          <span
            className={`h-2 w-2 rounded-full ${
              state === 'stopped'
                ? 'bg-rose-500'
                : state === 'approval'
                  ? 'bg-amber-500'
                  : state === 'busy'
                    ? 'bg-sky-500 animate-pulse'
                    : 'bg-emerald-500'
            }`}
          />
          {stateText}
        </div>
      )}
    </div>
  );
};
