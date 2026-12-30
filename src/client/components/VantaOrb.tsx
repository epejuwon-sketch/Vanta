import React from 'react';

interface VantaOrbProps {
  state: 'operational' | 'busy' | 'stopped' | 'approval';
  size?: 'sm' | 'lg';
  label?: string;
  listening?: boolean;
  showStatusPill?: boolean;
}

export const VantaOrb: React.FC<VantaOrbProps> = ({
  state,
  size = 'lg',
  label,
  listening = false,
  showStatusPill = true,
}) => {
  const stateText =
    label ??
    (state === 'stopped'
      ? 'Emergency Stop Active'
      : listening
        ? 'Listening…'
        : state === 'approval'
          ? 'Approval Pending'
          : state === 'busy'
            ? 'Thinking & Planning…'
            : 'Core Online');

  // Compact brand mark uses the user's exact crystalline iridescent logo sphere.
  if (size === 'sm') {
    const ringColor =
      state === 'stopped'
        ? 'ring-rose-400/70'
        : state === 'approval'
          ? 'ring-amber-400/70'
          : state === 'busy'
            ? 'ring-sky-400/80'
            : 'ring-white/80';
    return (
      <div
        className={`relative h-10 w-10 shrink-0 rounded-full ring-2 ${ringColor} shadow-md shadow-sky-900/10 overflow-hidden bg-white/60`}
        role="img"
        aria-label={`VANTA logo (${stateText})`}
      >
        <img
          src="/vanta-logo.png"
          alt="VANTA"
          className="h-full w-full object-cover vanta-logo-alive"
          draggable={false}
        />
      </div>
    );
  }

  // Hero living frosted pearl orb matching reference interface.
  const isBusy = state === 'busy' || listening;
  const palette =
    state === 'stopped'
      ? {
          cloudA: 'radial-gradient(circle, rgba(251,113,133,0.72) 0%, rgba(253,164,175,0.28) 45%, transparent 72%)',
          cloudB: 'radial-gradient(circle, rgba(244,63,94,0.52) 0%, rgba(225,29,72,0.18) 50%, transparent 75%)',
          cloudC: 'radial-gradient(circle, rgba(255,228,230,0.85) 0%, rgba(251,113,133,0.22) 55%, transparent 78%)',
          swirl:
            'conic-gradient(from 0deg, rgba(251,113,133,0.45), rgba(255,241,242,0.2), rgba(225,29,72,0.35), rgba(251,113,133,0.45))',
          dot: 'bg-rose-500',
        }
      : state === 'approval'
        ? {
            cloudA: 'radial-gradient(circle, rgba(253,224,71,0.58) 0%, rgba(251,191,36,0.22) 48%, transparent 74%)',
            cloudB: 'radial-gradient(circle, rgba(168,216,255,0.68) 0%, rgba(244,168,255,0.35) 50%, transparent 76%)',
            cloudC: 'radial-gradient(circle, rgba(255,251,235,0.92) 0%, rgba(253,186,116,0.28) 52%, transparent 76%)',
            swirl:
              'conic-gradient(from 0deg, rgba(251,191,36,0.36), rgba(147,232,255,0.4), rgba(244,168,255,0.32), rgba(251,191,36,0.36))',
            dot: 'bg-amber-500',
          }
        : {
            cloudA: 'radial-gradient(circle, rgba(248,142,245,0.72) 0%, rgba(235,170,255,0.36) 45%, transparent 72%)',
            cloudB: 'radial-gradient(circle, rgba(114,235,255,0.78) 0%, rgba(160,214,255,0.34) 48%, transparent 74%)',
            cloudC: 'radial-gradient(circle, rgba(164,178,255,0.68) 0%, rgba(226,184,255,0.28) 52%, transparent 76%)',
            swirl:
              'conic-gradient(from 0deg, rgba(125,243,255,0.42), rgba(246,144,244,0.48), rgba(168,186,255,0.38), rgba(255,255,255,0.42), rgba(125,243,255,0.42))',
            dot: isBusy ? 'bg-sky-500 animate-pulse' : 'bg-emerald-500',
          };

  return (
    <div
      className="flex flex-col items-center gap-5 select-none"
      role="status"
      aria-label={`VANTA orb status: ${stateText}`}
    >
      <div className={`relative flex items-center justify-center ${isBusy ? 'vanta-orb-float-busy vanta-orb-busy' : 'vanta-orb-float'}`}>
        {/* Soft outer breathing aurora glow */}
        <div
          className="vanta-orb-aura pointer-events-none absolute h-64 w-64 sm:h-76 sm:w-76 rounded-full blur-3xl opacity-70"
          style={{ background: palette.swirl }}
        />

        {/* Rotating iridescent orbital shimmer ring */}
        <div
          className="vanta-orb-ring pointer-events-none absolute h-[15.75rem] w-[15.75rem] sm:h-[18.75rem] sm:w-[18.75rem] rounded-full opacity-70"
          style={{
            background: palette.swirl,
            WebkitMask: 'radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2px))',
            mask: 'radial-gradient(farthest-side, transparent calc(100% - 3px), #000 calc(100% - 2px))',
          }}
        />

        {/* Soft voice-listening ripples */}
        {listening && (
          <>
            <span className="vanta-listen-ripple pointer-events-none absolute h-64 w-64 sm:h-72 sm:w-72 rounded-full border border-white/75" />
            <span
              className="vanta-listen-ripple pointer-events-none absolute h-64 w-64 sm:h-72 sm:w-72 rounded-full border border-sky-200/70"
              style={{ animationDelay: '0.6s' }}
            />
          </>
        )}

        {/* Main luminous frosted glass pearl */}
        <div className="vanta-orb-shell relative h-60 w-60 sm:h-72 sm:w-72 rounded-full overflow-hidden">
          {/* Rotating iridescent aurora haze */}
          <div
            className="vanta-aurora-swirl absolute -inset-6 rounded-full opacity-85 blur-2xl"
            style={{ background: palette.swirl }}
          />

          {/* Three independent drifting plasma clouds */}
          <div
            className="vanta-aurora-layer-a absolute -inset-4 rounded-full blur-2xl mix-blend-multiply dark:mix-blend-screen opacity-90"
            style={{ background: palette.cloudA }}
          />
          <div
            className="vanta-aurora-layer-b absolute -inset-4 rounded-full blur-2xl mix-blend-multiply dark:mix-blend-screen opacity-95"
            style={{ background: palette.cloudB }}
          />
          <div
            className="vanta-aurora-layer-c absolute -inset-6 rounded-full blur-2xl opacity-85 dark:mix-blend-screen"
            style={{ background: palette.cloudC }}
          />

          {/* Bright milky luminous center core */}
          <div
            className="vanta-aurora-core absolute inset-[16%] rounded-full blur-2xl"
            style={{
              background:
                'radial-gradient(circle at 46% 44%, rgba(255,255,255,0.98) 0%, rgba(255,255,255,0.72) 42%, rgba(255,255,255,0.12) 78%, transparent 100%)',
            }}
          />

          {/* Subtle crystalline outer glass frost rim */}
          <div
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{
              boxShadow:
                'inset 0 0 26px 8px rgba(255,255,255,0.72), inset 0 12px 24px rgba(255,255,255,0.85), inset 0 -14px 28px rgba(132,155,194,0.28)',
              border: '1.5px solid rgba(255,255,255,0.82)',
            }}
          />

          {/* Soft upper-left glass specular glint */}
          <div
            className="pointer-events-none absolute top-[7%] left-[15%] h-[22%] w-[48%] -rotate-12 rounded-full blur-md opacity-80"
            style={{
              background: 'linear-gradient(180deg, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0) 100%)',
            }}
          />
        </div>

        {/* Soft levitation shadow */}
        <div
          className="vanta-orb-shadow pointer-events-none absolute -bottom-7 h-5 w-40 rounded-full blur-xl"
          style={{ background: 'rgba(72, 92, 128, 0.34)' }}
        />
      </div>

      {showStatusPill && (
        <div className="mt-3 inline-flex items-center gap-2 rounded-full border border-white/80 dark:border-slate-700/80 bg-white/60 dark:bg-slate-900/70 px-3.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 shadow-sm backdrop-blur-md">
          <span className={`h-2 w-2 rounded-full ${palette.dot}`} />
          {stateText}
        </div>
      )}
    </div>
  );
};
