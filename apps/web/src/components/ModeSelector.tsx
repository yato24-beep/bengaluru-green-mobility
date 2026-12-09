import { Bus, Car, Footprints, TramFront } from 'lucide-react';
import type { TransitMode } from '../lib/store';
import { MODE_COLORS } from '../lib/format';

const MODES: Array<{ id: 'walk' | TransitMode; label: string; icon: typeof Bus; hint: string }> = [
  { id: 'walk', label: 'Walk', icon: Footprints, hint: 'Always used to reach stops' },
  { id: 'bus', label: 'Bus', icon: Bus, hint: 'BMTC buses' },
  { id: 'metro', label: 'Metro', icon: TramFront, hint: 'Namma Metro' },
  { id: 'car', label: 'Car', icon: Car, hint: 'Driving' },
];

/**
 * Four cells in one ruled strip. Active = solid ink with paper text, so the set
 * reads as a stamped control rather than a row of rounded chips. Walk is always on:
 * it is the connector, never a toggle.
 */
export function ModeSelector({
  modes,
  onToggle,
}: {
  modes: TransitMode[];
  onToggle: (mode: TransitMode) => void;
}) {
  return (
    <div
      className="grid grid-cols-4 gap-px border border-border-strong bg-border"
      role="group"
      aria-label="Travel modes"
    >
      {MODES.map((mode) => {
        const active = mode.id === 'walk' ? true : modes.includes(mode.id as TransitMode);
        const Icon = mode.icon;
        const color = MODE_COLORS[mode.id]!;
        return (
          <button
            key={mode.id}
            type="button"
            onClick={() => {
              if (mode.id === 'walk') return;
              onToggle(mode.id as TransitMode);
            }}
            aria-pressed={active}
            aria-disabled={false}
            title={mode.hint}
            className="flex min-h-[46px] flex-col items-center justify-center gap-1 px-1 py-1.5 transition-colors duration-150 ease-civic"
            style={{
              background: active ? 'var(--text)' : 'var(--surface)',
              color: active ? 'var(--surface)' : 'var(--text-muted)',
            }}
          >
            <Icon size={14} strokeWidth={1.9} style={{ color: active ? 'var(--surface)' : color }} aria-hidden />
            <span
              className="text-[9px] uppercase tracking-[0.16em]"
              style={{
                fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
                color: active ? 'var(--surface)' : 'var(--text-muted)',
              }}
            >
              {mode.label}
            </span>
            <span className="sr-only">{active ? 'on' : 'off'}</span>
          </button>
        );
      })}
    </div>
  );
}
