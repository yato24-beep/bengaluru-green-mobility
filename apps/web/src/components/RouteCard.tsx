import { Bus, Car, ChevronDown, Footprints, TramFront } from 'lucide-react';
import type { Route } from '@zephyr/shared';
import { MODE_COLORS, bandColor, concentration, distance, percent, relativeTime } from '../lib/format';
import { useCountUp } from '../lib/useCountUp';

const ICONS = {
  walk: Footprints,
  bus: Bus,
  metro: TramFront,
  car: Car,
} as const;

const KIND_LABEL = {
  cleanest: 'Cleanest',
  fastest: 'Fastest',
  balanced: 'Balanced',
} as const;

function kindLabel(kinds: Route['kinds']): string {
  if (kinds.length > 2) return 'Fastest · Balanced · Cleanest';
  if (kinds.length === 2) return kinds.map((kind) => KIND_LABEL[kind]).join(' · ');
  return KIND_LABEL[kinds[0] ?? 'balanced'];
}

function ModeStrip({ route }: { route: Route }) {
  return (
    <div
      className="flex items-center gap-1"
      aria-label={`Modes: ${route.legs.map((leg) => leg.mode).join(', ')}`}
    >
      {route.legs.map((leg, index) => {
        const Icon = ICONS[leg.mode];
        return (
          <span
            key={`${leg.mode}-${index}`}
            className="grid h-4 w-4 place-items-center border"
            style={{
              borderColor: `color-mix(in srgb, ${MODE_COLORS[leg.mode]} 45%, transparent)`,
              background: `color-mix(in srgb, ${MODE_COLORS[leg.mode]} 12%, transparent)`,
            }}
            title={`${leg.mode} ${Math.round(leg.minutes)} min`}
          >
            <Icon size={10} strokeWidth={2.2} style={{ color: MODE_COLORS[leg.mode] }} aria-hidden />
          </span>
        );
      })}
    </div>
  );
}

/** Two thin rules: this route's dose against the fastest route's dose. */
function ComparisonBars({ dose, fastestDose, band }: { dose: number; fastestDose: number; band: string }) {
  const max = Math.max(dose, fastestDose, 1);
  const rows = [
    { label: 'This route', value: dose, color: bandColor(band) },
    { label: 'Fastest', value: fastestDose, color: 'var(--border-strong)' },
  ];
  return (
    <div className="mt-2.5 space-y-1" aria-label="Estimated dose compared with the fastest route">
      {rows.map((row) => (
        <div key={row.label} className="flex items-center gap-2">
          <span className="w-[58px] shrink-0 text-[8.5px] uppercase tracking-[0.14em] text-muted">
            {row.label}
          </span>
          <span className="h-[3px] flex-1 overflow-hidden bg-sunken">
            <span
              className="block h-full transition-[width] duration-500 ease-civic"
              style={{ width: `${Math.max(3, (row.value / max) * 100)}%`, background: row.color }}
            />
          </span>
        </div>
      ))}
    </div>
  );
}

function LegTimeline({ route }: { route: Route }) {
  const numbered = route.legs.length > 1;
  return (
    <ol className="mt-2.5 border-t border-border">
      {route.legs.map((leg, index) => {
        const Icon = ICONS[leg.mode];
        const label =
          leg.mode === 'bus' && leg.routeName
            ? `Bus ${leg.routeName}`
            : leg.mode === 'metro' && leg.routeName
              ? `Metro ${leg.routeName}`
              : leg.mode === 'car'
                ? 'Drive'
                : 'Walk';
        const colour = MODE_COLORS[leg.mode];
        return (
          <li key={index} className="flex items-start gap-2 border-b border-border py-2 last:border-0">
            {numbered && (
              <span
                className="mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center border text-[9px]"
                style={{
                  borderColor: `color-mix(in srgb, ${colour} 60%, transparent)`,
                  color: colour,
                  background: `color-mix(in srgb, ${colour} 10%, transparent)`,
                  fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
                }}
                aria-hidden
              >
                {index + 1}
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 truncate text-[12.5px]">
                  <Icon size={11} strokeWidth={2} style={{ color: colour }} aria-hidden />
                  <span className="truncate">{label}</span>
                  <span className="shrink-0 text-[10.5px] text-muted">· {Math.round(leg.minutes)} min</span>
                </span>
                <span className="shrink-0 text-[10.5px] text-muted">{concentration(leg.avgPm25)}</span>
              </div>
              <p className="truncate text-[10.5px] text-muted">
                {leg.from} → {leg.to}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function RouteCard({
  route,
  active,
  onSelect,
  index,
  fastestDose,
  fastestPm25,
  stationCount,
  dataAsOf,
}: {
  route: Route;
  active: boolean;
  onSelect: () => void;
  index: number;
  fastestDose: number;
  fastestPm25: number;
  stationCount: number;
  dataAsOf: string | null;
}) {
  const change = route.comparison.exposureChangePctVsFastest;
  const extra = route.comparison.extraMinutesVsFastest;
  const animated = useCountUp(change);
  const tone = change < 0 ? 'var(--success)' : change > 0 ? 'var(--accent)' : 'var(--text)';

  return (
    <li className="fade-rise" style={{ animationDelay: `${index * 60}ms` }}>
      <div
        className={`ticket relative overflow-hidden border transition-colors duration-150 ease-civic ${
          active ? 'border-[var(--text)] bg-surface-raised' : 'border-border-strong bg-surface'
        }`}
      >
        {active && (
          <span className="absolute inset-y-0 left-0 w-[3px] bg-accent" aria-hidden />
        )}
        <button type="button" onClick={onSelect} aria-expanded={active} className="w-full p-3 pl-3.5 text-left">
          <div className="flex items-center justify-between gap-2">
            <span
              className="text-[8.5px] font-medium uppercase tracking-[0.18em]"
              style={{ color: 'var(--accent-text)', fontFamily: "'IBM Plex Mono', ui-monospace, monospace" }}
            >
              {kindLabel(route.kinds)}
            </span>
            <span className="flex items-center gap-1.5">
              <ModeStrip route={route} />
              <ChevronDown
                size={13}
                strokeWidth={2}
                aria-hidden
                className={`text-muted transition-transform duration-200 ${active ? 'rotate-180' : ''}`}
              />
            </span>
          </div>

          <div className="mt-1 flex items-end justify-between gap-3">
            <div>
              <div className="flex items-baseline gap-1">
                <span className="font-display text-[34px] leading-[0.82] tracking-[-0.03em] tabular">
                  {Math.round(route.totalMinutes)}
                </span>
                <span className="text-[9px] uppercase tracking-[0.14em] text-muted">min</span>
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-[0.1em] text-muted">
                {distance(route.distanceM)} · {concentration(route.avgPm25)}
              </div>
            </div>
            <div className="max-w-[150px] text-right">
              {change === 0 ? (
                <div className="font-display text-[14px] leading-[1.1] tracking-[-0.01em]">
                  No cleaner option available
                </div>
              ) : (
                <div
                  className="font-display text-[30px] leading-[0.85] tracking-[-0.03em] tabular"
                  style={{ color: tone }}
                >
                  {`${animated < 0 ? '−' : '+'}${Math.abs(Math.round(animated))}%`}
                </div>
              )}
              <div
                className="mt-1 text-[9.5px] tabular text-muted"
                title="Average PM2.5 on this route against the fastest route"
              >
                {route.avgPm25.toFixed(1)} vs {fastestPm25.toFixed(1)} µg/m³
              </div>
              <div className="text-[8px] uppercase tracking-[0.12em] text-muted">vs fastest</div>
            </div>
          </div>

          <ComparisonBars dose={route.totalDoseUg} fastestDose={fastestDose} band={route.aqiBand} />
        </button>

        {active && (
          <div className="border-t border-border px-3 pb-3">
            <p className="mt-2 flex items-center justify-between text-[9.5px] uppercase tracking-[0.12em] text-muted">
              <span>{extra <= 0 ? 'Same time as fastest' : `+${Math.round(extra)} min vs fastest`}</span>
              <span className="inline-flex items-center gap-1">
                <span
                  className="h-1.5 w-1.5 shrink-0"
                  style={{ background: bandColor(route.aqiBand) }}
                  aria-hidden
                />
                {route.aqiBand}
              </span>
            </p>
            <LegTimeline route={route} />

            {route.why.length > 0 && (
              <div className="mt-2.5 border-t border-border pt-2">
                <p className="label mb-1">Why this route</p>
                <ul className="space-y-1 text-[11.5px] text-muted">
                  {route.why.slice(0, 3).map((line, lineIndex) => (
                    <li key={lineIndex} className="flex gap-1.5">
                      <span className="mt-1.5 h-1 w-1 shrink-0 bg-border-strong" aria-hidden />
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <p className="mt-2 text-[9.5px] uppercase tracking-[0.1em] text-muted">
              Estimated from {stationCount > 0 ? `${stationCount} stations` : 'the regional model'}, updated{' '}
              {relativeTime(dataAsOf)}
            </p>
          </div>
        )}
      </div>
    </li>
  );
}

export { percent };
