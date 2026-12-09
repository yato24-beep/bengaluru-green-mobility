import type { ReactNode } from 'react';
import { Footprints, Info, Share2 } from 'lucide-react';
import type { RouteResponse } from '@zephyr/shared';
import type { TransitMode } from '../lib/store';
import { RouteCard } from './RouteCard';
import type { PlannerError } from '../pages/Planner';

function Note({ tone = 'muted', children }: { tone?: 'muted' | 'accent' | 'ink'; children: ReactNode }) {
  const border =
    tone === 'accent' ? 'var(--accent)' : tone === 'ink' ? 'var(--text)' : 'var(--border-strong)';
  return (
    <p
      className="border border-l-[3px] px-2.5 py-2 text-[11px] leading-snug"
      style={{ borderColor: 'var(--border)', borderLeftColor: border, background: 'var(--surface)' }}
    >
      {children}
    </p>
  );
}

function Header({ response, onShare }: { response: RouteResponse; onShare: () => void }) {
  const count = response.routes.length;
  return (
    <div className="flex items-end justify-between gap-2 border-b border-border-strong pb-1.5 pt-1">
      <div>
        <p className="text-[10px] uppercase tracking-[0.18em] text-muted">
          {count === 1 ? 'One route' : `${count} routes`}
        </p>
        <p className="mt-0.5 font-display text-[17px] leading-none tracking-[-0.02em]">
          Fastest · Balanced · Cleanest
        </p>
      </div>
      <button
        type="button"
        onClick={onShare}
        className="icon-btn h-8 w-8"
        aria-label="Copy a link to this search"
        title="Copy link"
      >
        <Share2 size={13} strokeWidth={1.9} aria-hidden />
      </button>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="space-y-2" aria-live="polite">
      <div className="flex items-center gap-2">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden />
        <p className="text-[10px] uppercase tracking-[0.16em] text-muted">Reading live air data</p>
      </div>
      <div className="skeleton h-[104px] w-full" />
      <p className="text-[10px] uppercase tracking-[0.16em] text-muted">Finding the cleanest path</p>
      <div className="skeleton h-[70px] w-full" />
      <div className="skeleton h-[70px] w-full" />
    </div>
  );
}

export interface ResultsProps {
  response: RouteResponse | undefined;
  error: PlannerError;
  loading: boolean;
  warming: boolean;
  offline: boolean;
  activeIndex: number;
  modes: TransitMode[];
  stationCount: number;
  onActiveIndex: (index: number) => void;
  onEnableMode: (mode: TransitMode) => void;
  onShare: () => void;
  onRetry: () => void;
}

export function Results(props: ResultsProps) {
  const { response, error, loading, warming, offline, activeIndex, stationCount } = props;

  if (offline) {
    return (
      <div className="border border-border-strong bg-surface p-3" role="alert">
        <p className="label">Offline</p>
        <p className="mt-1 text-[12px]">Reconnect to read the live air field. Saved searches stay in the link.</p>
      </div>
    );
  }

  if (loading) return <Skeleton />;

  if (warming) {
    return (
      <div className="border border-border-strong bg-surface p-3" role="status">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-accent" aria-hidden />
          <p className="label">Waking the routing engine</p>
        </div>
        <p className="mt-1 text-[12px] text-muted">The free server sleeps when idle. This takes a few seconds.</p>
        <button type="button" className="btn mt-2 h-9 min-h-0" onClick={props.onRetry}>
          Try again
        </button>
      </div>
    );
  }

  if (error) {
    const noRoute = error.code === 'NO_ROUTE_WITH_MODES' || error.code === 'NO_WALK_ACCESS';
    return (
      <div className="border border-border-strong bg-surface p-3" role="alert">
        <p className="font-display text-[17px] leading-none">
          {noRoute ? 'No route with these modes' : 'Route unavailable'}
        </p>
        <p className="mt-1 text-[12px] text-muted">{error.hint ?? error.message}</p>

        {error.code === 'DATA_UNAVAILABLE' && (
          <button type="button" className="btn mt-2 h-9 min-h-0" onClick={props.onRetry}>
            Try again
          </button>
        )}
      </div>
    );
  }

  if (!response) {
    return (
      <div className="border border-dashed border-border-strong p-3">
        <p className="font-display text-[17px] leading-none">Two points, three routes</p>
        <p className="mt-1 text-[12px] text-muted">
          Set a From and a To. You can also tap the map twice: start, then destination.
        </p>
      </div>
    );
  }

  const fastestRoute =
    response.routes.find((route) => route.kinds.includes('fastest')) ??
    response.routes.reduce((lowest, route) => (route.avgPm25 < lowest.avgPm25 ? route : lowest));
  const fastestDose = fastestRoute.totalDoseUg;
  const fastestPm25 = fastestRoute.avgPm25;

  const walkingOnly = response.routes.length === 1 && response.routes[0]?.family === 'walk';
  const wantsTransit = props.modes.includes('bus') || props.modes.includes('metro');
  const hasTransit = response.routes.some((route) => route.family === 'transit');

  return (
    <div className="space-y-2">
      <Header response={response} onShare={props.onShare} />

      {response.sourceMode !== 'stations' && (
        <Note tone="accent">
          {response.sourceMode === 'regional'
            ? 'Regional model only. No live station readings on this route.'
            : 'Limited station coverage near this route — blended with the regional model.'}
        </Note>
      )}

      {walkingOnly && <Note tone="ink">Walking is cleaner and about as fast for this trip.</Note>}

      {wantsTransit && !hasTransit && (
        <Note>No bus or metro option within the time guard for this trip.</Note>
      )}

      <ul className="space-y-2" aria-live="polite">
        {response.routes.map((route, index) => (
          <RouteCard
            key={route.id}
            route={route}
            index={index}
            active={index === activeIndex}
            onSelect={() => props.onActiveIndex(index)}
            fastestDose={fastestDose}
            fastestPm25={fastestPm25}
            stationCount={stationCount}
            dataAsOf={response.dataAsOf}
          />
        ))}
      </ul>

      <p className="flex items-start gap-1.5 pt-1 text-[10px] leading-relaxed text-muted">
        <Info size={11} strokeWidth={1.8} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          Estimated exposure, not measured street air.{' '}
          {response.confidence.notes[0] ?? 'Higher confidence near stations.'}
        </span>
      </p>

    </div>
  );
}

export { Footprints };
