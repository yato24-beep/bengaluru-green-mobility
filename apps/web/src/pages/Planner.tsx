import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Layers } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import type { RouteResponse } from '@zephyr/shared';
import { Header } from '../components/Header';
import { Wordmark } from '../components/Wordmark';
import { MapView } from '../components/MapView';
import { MapViewGoogle } from '../components/MapViewGoogle';
import { AirNow, airSummary } from '../components/AirNow';
import { RouteForm } from '../components/RouteForm';
import { ModeSelector } from '../components/ModeSelector';
import { Results } from '../components/Results';
import { api, ApiError } from '../lib/api';
import { usePlanner, type Place, type TransitMode } from '../lib/store';

export type PlannerError = {
  code: string;
  message: string;
  hint?: string;
} | null;

function parsePlace(value: string | null): Place | null {
  if (!value) return null;
  const [lat, lon, ...label] = value.split(',');
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return { lat: latitude, lon: longitude, label: decodeURIComponent(label.join(',')) || 'Point' };
}

function encodePlace(place: Place | null): string | null {
  if (!place) return null;
  return `${place.lat.toFixed(5)},${place.lon.toFixed(5)},${encodeURIComponent(place.label)}`;
}

const SHEET_HEIGHT = { peek: '96px', half: '54dvh', full: '90dvh' } as const;
type SheetSnap = keyof typeof SHEET_HEIGHT;

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window === 'undefined' ? false : window.matchMedia(query).matches,
  );
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}

/** Google is primary when a browser key is set; MapLibre/OpenFreeMap is the fallback. */
const GOOGLE_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
const MAP_PROVIDER =
  (import.meta.env.VITE_MAP_PROVIDER as string | undefined) ?? (GOOGLE_KEY ? 'google' : 'openfreemap');

export function PlannerPage() {
  const planner = usePlanner();
  const [googleFailed, setGoogleFailed] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [sheet, setSheet] = useState<SheetSnap>('half');
  const [error, setError] = useState<PlannerError>(null);
  const [warming, setWarming] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine);
  // The map (and Google's ~1 MB of JavaScript) mounts just after the first paint, so
  // the search panel is what a reader sees first on a slow connection.
  const [mapReady, setMapReady] = useState(false);
  const initialised = useRef(false);
  const desktop = useMediaQuery('(min-width: 1024px)');

  useEffect(() => {
    const id = window.setTimeout(() => setMapReady(true), 350);
    return () => window.clearTimeout(id);
  }, []);

  const meta = useQuery({ queryKey: ['meta'], queryFn: api.meta, staleTime: 5 * 60_000, retry: 1 });
  const stations = useQuery({
    queryKey: ['stations'],
    queryFn: api.stations,
    refetchInterval: 5 * 60_000,
    retry: 1,
  });
  const field = useQuery({
    queryKey: ['field'],
    queryFn: api.field,
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
    retry: 1,
  });

  const air = useMemo(() => airSummary(stations.data, field.data), [stations.data, field.data]);

  useEffect(() => {
    const online = () => setOffline(false);
    const gone = () => setOffline(true);
    window.addEventListener('online', online);
    window.addEventListener('offline', gone);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', gone);
    };
  }, []);

  // Restore a shared search on first load.
  useEffect(() => {
    if (initialised.current) return;
    initialised.current = true;
    const from = parsePlace(searchParams.get('from'));
    const to = parsePlace(searchParams.get('to'));
    const modes = searchParams.get('modes');
    const at = searchParams.get('at');
    if (from) planner.setOrigin(from);
    if (to) planner.setDestination(to);
    if (modes !== null) {
      const parsed = modes
        .split(',')
        .filter((mode): mode is TransitMode => mode === 'bus' || mode === 'metro' || mode === 'car');
      planner.setModes(parsed);
    }
    if (at) planner.setDepartAt(at);
  }, []);

  // Keep the URL shareable.
  useEffect(() => {
    const params = new URLSearchParams();
    const from = encodePlace(planner.origin);
    const to = encodePlace(planner.destination);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    params.set('modes', planner.modes.join(','));
    if (planner.departAt) params.set('at', planner.departAt);
    setSearchParams(params, { replace: true });
  }, [planner.origin, planner.destination, planner.modes, planner.departAt]);

  const mutation = useMutation<RouteResponse, Error, void>({
    mutationFn: () => {
      if (!planner.origin || !planner.destination) return Promise.reject(new Error('missing points'));
      return api.route({
        origin: planner.origin,
        destination: planner.destination,
        modes: planner.modes,
        departAt: planner.departAt ?? undefined,
      });
    },
    onSuccess: () => {
      setError(null);
      setWarming(false);
    },
    onError: (caught) => {
      if (caught instanceof ApiError) {
        setError({ code: caught.code, message: caught.message, hint: caught.hint });
        setWarming(caught.code === 'SERVER_WARMING');
      } else {
        setError({ code: 'INTERNAL_ERROR', message: 'Could not plan this journey.' });
      }
    },
  });

  const modeKey = planner.modes.join(',');
  const departKey = planner.departAt ?? 'now';
  const run = mutation.mutate;

  useEffect(() => {
    if (!planner.origin || !planner.destination) return;
    const timer = setTimeout(() => run(), 400);
    return () => clearTimeout(timer);
  }, [planner.origin, planner.destination, modeKey, departKey]);

  useEffect(() => {
    if (mutation.data) planner.setActiveRouteIndex(0);
  }, [mutation.data]);

  const handleMapClick = useCallback(
    async (lat: number, lon: number) => {
      let label = 'Dropped pin';
      try {
        const result = await api.reverse(lat, lon);
        if (result.label) label = result.label;
      } catch {
        /* reverse geocoding is optional */
      }
      const place: Place = { lat, lon, label };
      if (!planner.origin || (planner.origin && planner.destination)) {
        planner.setOrigin(place);
        planner.setDestination(null);
        setSheet('half');
        return;
      }
      planner.setDestination(place);
      setSheet('half');
    },
    [planner],
  );

  const handlePinMove = useCallback(
    (kind: 'origin' | 'destination', lat: number, lon: number) => {
      const existing = kind === 'origin' ? planner.origin : planner.destination;
      const place: Place = { lat, lon, label: existing?.label ?? 'Dropped pin' };
      if (kind === 'origin') planner.setOrigin(place);
      else planner.setDestination(place);
    },
    [planner],
  );

  const share = useCallback(async () => {
    const url = window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setToast('Link copied');
    } catch {
      setToast('Copy the page address to share');
    }
    setTimeout(() => setToast(null), 2400);
  }, []);

  // Drag the sheet handle: a small swipe moves one snap point.
  const dragStart = useRef<number | null>(null);
  const onHandleDown = (event: React.PointerEvent) => {
    dragStart.current = event.clientY;
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
  };
  const onHandleUp = (event: React.PointerEvent) => {
    if (dragStart.current === null) return;
    const delta = event.clientY - dragStart.current;
    dragStart.current = null;
    if (delta < -46) setSheet(sheet === 'peek' ? 'half' : 'full');
    else if (delta > 46) setSheet(sheet === 'full' ? 'half' : 'peek');
  };

  const form = (
    <RouteForm
      origin={planner.origin}
      destination={planner.destination}
      modes={planner.modes}
      departAt={planner.departAt}
      onOrigin={planner.setOrigin}
      onDestination={planner.setDestination}
      onToggleMode={planner.toggleMode}
                onDepartAt={planner.setDepartAt}
        />
  );

  const results = (
    <Results
      response={mutation.data}
      error={error}
      loading={mutation.isPending}
      warming={warming}
      offline={offline}
      activeIndex={planner.activeRouteIndex}
      modes={planner.modes}
      stationCount={meta.data?.stationCount ?? stations.data?.features.length ?? 0}
      onActiveIndex={planner.setActiveRouteIndex}
      onEnableMode={(mode) => planner.toggleMode(mode)}
      onShare={share}
      onRetry={() => run()}
    />
  );

  return (
    <div className="relative h-[100dvh] w-full overflow-hidden bg-bg">
      {!mapReady && <div className="absolute inset-0 bg-bg" aria-hidden />}
      {mapReady && (MAP_PROVIDER !== 'openfreemap' && GOOGLE_KEY && !googleFailed ? (
        <MapViewGoogle
          routes={mutation.data?.routes ?? []}
          activeIndex={planner.activeRouteIndex}
          onSelectRoute={planner.setActiveRouteIndex}
          origin={planner.origin}
          destination={planner.destination}
          onMapClick={handleMapClick}
          onPinMove={handlePinMove}
          stations={stations.data ?? null}
          field={field.data ?? null}
          showAirField={planner.showAirField}
          compact={!desktop}
          desktopPanelWidth={424}
          bottomInset={desktop ? 0 : sheet === 'peek' ? 96 : sheet === 'half' ? 380 : 620}
          onError={() => setGoogleFailed(true)}
        />
      ) : (
      <MapView
        routes={mutation.data?.routes ?? []}
        activeIndex={planner.activeRouteIndex}
        onSelectRoute={planner.setActiveRouteIndex}
        origin={planner.origin}
        destination={planner.destination}
        onMapClick={handleMapClick}
        onPinMove={handlePinMove}
        stations={stations.data ?? null}
        field={field.data ?? null}
        showAirField={planner.showAirField}
        colorByAir={planner.colorByAir}
        compact={!desktop}
        desktopPanelWidth={424}
        bottomInset={desktop ? 0 : sheet === 'peek' ? 96 : sheet === 'half' ? 380 : 620}
      />
      ))}

      <Header />

      {/* Desktop: one compact floating card, scrolls inside, never a full-height box. */}
      <section
        aria-label="Plan a journey"
        className="floating absolute left-4 top-4 z-20 hidden w-[400px] flex-col overflow-hidden lg:flex"
        style={{ maxHeight: 'calc(100dvh - 32px)' }}
      >
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 pt-3.5">
          <div className="flex items-center justify-between gap-2 border-b border-border-strong pb-2">
            <span className="flex items-center gap-2 text-[10px] uppercase tracking-[0.22em]">
              <Wordmark name={meta.data?.service.name} />
              <span className="text-muted">/ BLR</span>
            </span>
            <span className="text-[9px] uppercase tracking-[0.14em] text-muted">
              {meta.data ? `${meta.data.stationCount} stations` : 'Live air'}
            </span>
          </div>

          <div className="space-y-1">
            <h1 className="text-[30px] leading-[0.98] tracking-[-0.03em]">
              Breathe easier
              <br />
              on your commute.
            </h1>
            <p className="text-[12px] text-muted">Find the cleanest way across Bengaluru.</p>
          </div>

          <AirNow
            value={air.value}
            band={air.band}
            updatedAt={air.updatedAt}
            stationCount={air.stationCount}
            loading={field.isLoading && stations.isLoading}
            onRefresh={() => void field.refetch()}
          />

          {form}
          {results}
        </div>
      </section>

      {/* Map layers + legend, bottom centre on desktop so the panel never covers it. */}
      <div className="absolute bottom-4 left-1/2 z-20 hidden -translate-x-1/2 flex-col items-center gap-2 lg:flex">
        {layersOpen && (
          <div className="floating w-[212px] p-2" role="dialog" aria-label="Map layers">
            <label className="flex min-h-[40px] cursor-pointer items-center justify-between gap-2 px-2 text-[12px] hover:bg-sunken">
              Air quality layer
              <input
                type="checkbox"
                checked={planner.showAirField}
                onChange={(event) => planner.setShowAirField(event.target.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
            </label>
            <label className="flex min-h-[40px] cursor-pointer items-center justify-between gap-2 px-2 text-[12px] hover:bg-sunken">
              Colour routes by air
              <input
                type="checkbox"
                checked={planner.colorByAir}
                onChange={(event) => planner.setColorByAir(event.target.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
            </label>
          </div>
        )}

        <div className="floating flex items-center gap-3 px-2.5 py-2">
          <div>
            <p className="text-[9px] tracking-[0.1em] text-muted">Estimated PM2.5, µg/m³</p>
            <div
              className="mt-1 h-[3px] w-[132px]"
              style={{
                background:
                  'linear-gradient(90deg, var(--ramp-1), var(--ramp-2), var(--ramp-3), var(--ramp-4), var(--ramp-5), var(--ramp-6))',
              }}
            />
            <div className="mt-0.5 flex justify-between text-[8.5px] tabular text-muted">
              <span>0</span>
              <span>60</span>
              <span>120</span>
              <span>300+</span>
            </div>
          </div>
          <button
            type="button"
            className="grid h-9 w-9 place-items-center text-muted transition-colors hover:bg-sunken hover:text-ink"
            aria-label="Map layers"
            aria-expanded={layersOpen}
            onClick={() => setLayersOpen((open) => !open)}
          >
            <Layers size={15} strokeWidth={1.9} aria-hidden />
          </button>
        </div>
      </div>

      {toast && (
        <div
          role="status"
          className="absolute left-1/2 top-20 z-40 -translate-x-1/2 border border-[var(--text)] bg-ink px-3.5 py-1.5 text-[10px] uppercase tracking-[0.14em] text-bg shadow-lift"
        >
          {toast}
        </div>
      )}

      {/* Mobile: bottom sheet with three snap points. */}
      <section
        aria-label="Search and routes"
        className="floating absolute inset-x-2 bottom-2 z-20 flex flex-col overflow-hidden lg:hidden"
        style={{
          height: SHEET_HEIGHT[sheet],
          transition: 'height 320ms cubic-bezier(.2,.8,.2,1)',
          paddingBottom: 'env(safe-area-inset-bottom)',
        }}
      >
        <button
          type="button"
          className="flex h-6 w-full shrink-0 items-center justify-center"
          aria-label={sheet === 'peek' ? 'Expand panel' : sheet === 'full' ? 'Collapse panel' : 'Resize panel'}
          onPointerDown={onHandleDown}
          onPointerUp={onHandleUp}
          onClick={() => setSheet(sheet === 'peek' ? 'half' : sheet === 'half' ? 'full' : 'peek')}
        >
          <span className="h-1 w-10 rounded-full bg-border-strong" />
        </button>

        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-3 pb-3">
          <div className="flex items-center justify-between">
            <Wordmark
              name={meta.data?.service.name}
              className="text-[10px] uppercase tracking-[0.2em]"
            />
            <span className="text-[9px] uppercase tracking-[0.12em] text-muted">
              {air.value !== null ? `PM2.5 ${Math.round(air.value)} · ${air.band ?? 'regional'}` : 'Live air'}
            </span>
          </div>

          {sheet !== 'peek' && form}
          {sheet === 'peek' && (
            <div className="px-1 pb-1">
              <ModeSelector modes={planner.modes} onToggle={planner.toggleMode} />
            </div>
          )}
          {results}
        </div>
      </section>

      <div className="sr-only" aria-live="polite">
        {mutation.data
          ? `${mutation.data.routes.length} routes found. Fastest ${Math.round(
              mutation.data.fastestMinutes ?? 0,
            )} minutes.`
          : ''}
      </div>
    </div>
  );
}
