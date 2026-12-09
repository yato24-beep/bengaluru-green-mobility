import { ArrowUpDown } from 'lucide-react';
import type { Place, TransitMode } from '../lib/store';
import { ModeSelector } from './ModeSelector';
import { PlaceInput } from './PlaceInput';
import { TimePicker } from './TimePicker';

export function RouteForm({
  origin,
  destination,
  modes,
  departAt,
  onOrigin,
  onDestination,
  onToggleMode,
  onDepartAt,
}: {
  origin: Place | null;
  destination: Place | null;
  modes: TransitMode[];
  departAt: string | null;
  onOrigin: (place: Place | null) => void;
  onDestination: (place: Place | null) => void;
  onToggleMode: (mode: TransitMode) => void;
  onDepartAt: (value: string | null) => void;
}) {
  return (
    <div className="space-y-2.5">
      <div className="border border-border-strong bg-surface">
        <div className="relative">
          <div className="border-b border-border-strong">
            <PlaceInput
              label="From"
              placeholder="Start in Bengaluru"
              value={origin}
              onChange={onOrigin}
              allowLocate
            />
          </div>
          <PlaceInput
            label="To"
            placeholder="Where to?"
            value={destination}
            onChange={onDestination}
          />
          <button
            type="button"
            onClick={() => {
              const from = origin;
              onOrigin(destination);
              onDestination(from);
            }}
            className="icon-btn absolute right-2 top-[42px] h-7 w-7 border-border-strong bg-surface text-muted hover:text-ink"
            aria-label="Swap origin and destination"
            title="Swap"
          >
            <ArrowUpDown size={12} strokeWidth={2} aria-hidden />
          </button>
        </div>

        <div className="border-t border-border-strong">
          <ModeSelector modes={modes} onToggle={onToggleMode} />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border-strong px-2.5 py-2">
          <TimePicker value={departAt} onChange={onDepartAt} />
          <span className="text-[9px] uppercase tracking-[0.14em] text-muted">Estimated PM2.5 dose</span>
        </div>
      </div>
    </div>
  );
}
