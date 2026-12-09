import { RefreshCw } from 'lucide-react';
import { bandColor, concentration, relativeTime } from '../lib/format';
import { useCountUp } from '../lib/useCountUp';

interface Props {
  value: number | null;
  band: string | null;
  updatedAt: string | null;
  stationCount: number;
  loading: boolean;
  onRefresh?: () => void;
}

/**
 * The live-air hero: the number the whole product is about. In Signal it reads like
 * an instrument readout — a serif figure, a hairline scale, mono labels — and counts
 * up on first paint so the page feels alive without moving anything around.
 */
export function AirNow({ value, band, updatedAt, stationCount, loading, onRefresh }: Props) {
  const animated = useCountUp(value ?? 0, 900);
  const scale = value === null ? 0 : Math.max(3, Math.min(100, (value / 300) * 100));
  const colour = bandColor(band ?? '');

  return (
    <section
      aria-label="Air quality right now"
      className="relative overflow-hidden border border-border-strong p-3"
      style={{ background: 'var(--air-gradient)' }}
    >
      {loading ? (
        <div className="space-y-2" aria-live="polite">
          <div className="skeleton h-2.5 w-16" />
          <div className="skeleton h-9 w-28" />
          <div className="skeleton h-1 w-full" />
        </div>
      ) : value === null ? (
        <div>
          <p className="label">Air now</p>
          <p className="mt-1 text-sm text-muted">Waiting for the first station reading.</p>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between gap-2">
            <span className="label flex items-center gap-1.5">
              <span
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ background: colour }}
                aria-hidden
              />
              Air now
            </span>
            <span className="flex items-center gap-1.5">
              <span
                className="border px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-[0.16em]"
                style={{
                  color: colour,
                  borderColor: `color-mix(in srgb, ${colour} 55%, transparent)`,
                  background: `color-mix(in srgb, ${colour} 10%, transparent)`,
                  fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
                }}
              >
                {band ?? 'Estimated'}
              </span>
              {onRefresh && (
                <button
                  type="button"
                  onClick={onRefresh}
                  className="grid h-6 w-6 place-items-center text-muted transition-colors hover:text-ink"
                  aria-label="Refresh air data"
                  title="Refresh air data"
                >
                  <RefreshCw size={11} strokeWidth={2} aria-hidden />
                </button>
              )}
            </span>
          </div>

          <p className="mt-1 flex items-baseline gap-1.5">
            <span className="font-display text-[52px] leading-[0.82] tracking-[-0.04em] tabular">
              {Math.round(animated)}
            </span>
            <span className="text-[10px] tracking-[0.06em] text-muted">µg/m³ PM2.5</span>
          </p>

          <div className="mt-2 h-[3px] w-full" style={{ background: 'var(--border)' }}>
            <div
              className="h-full transition-[width] duration-700 ease-civic"
              style={{ width: `${scale}%`, background: colour }}
            />
          </div>

          <p className="mt-1.5 text-[10px] uppercase tracking-[0.12em] text-muted">
            Updated {relativeTime(updatedAt)} ·{' '}
            {stationCount > 0 ? `${stationCount} stations` : 'regional model'}
          </p>
        </>
      )}
    </section>
  );
}

export function airSummary(
  stations: { features: Array<{ properties: { value: number; band: string | null; observedAt: string } }> } | undefined,
  field: { pm25: number[]; width: number; height: number; generatedAt: string } | undefined,
): { value: number | null; band: string | null; updatedAt: string | null; stationCount: number } {
  const features = stations?.features ?? [];
  if (features.length > 0) {
    const sum = features.reduce((total, feature) => total + feature.properties.value, 0);
    const latest = features
      .map((feature) => feature.properties.observedAt)
      .sort()
      .at(-1);
    const value = sum / features.length;
    return {
      value,
      band: features[0]?.properties.band ?? null,
      updatedAt: latest ?? null,
      stationCount: features.length,
    };
  }
  if (field && field.pm25.length > 0) {
    const mid = Math.floor(field.height / 2) * field.width + Math.floor(field.width / 2);
    return {
      value: field.pm25[mid] ?? null,
      band: null,
      updatedAt: field.generatedAt,
      stationCount: 0,
    };
  }
  return { value: null, band: null, updatedAt: null, stationCount: 0 };
}

export function airSummaryLabel(stationCount: number): string {
  return stationCount > 0 ? 'City average from live stations' : 'Regional model estimate';
}

export function AirNowFootnote({ stationCount }: { stationCount: number }) {
  return <span className="text-[11px] text-muted">{airSummaryLabel(stationCount)}</span>;
}

export { concentration };
