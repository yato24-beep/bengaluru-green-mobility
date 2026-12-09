import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Tabs from '@radix-ui/react-tabs';
import { Link } from 'react-router-dom';
import { Download, RefreshCw } from 'lucide-react';
import type { HotspotsResponse } from '@zephyr/shared';
import { Header } from '../components/Header';
import { Wordmark } from '../components/Wordmark';
import { MapView, type HotspotCell } from '../components/MapView';
import { AdminDialog } from '../components/AdminDialog';
import { api, ApiError } from '../lib/api';
import { onAdminTokenChange, readAdminToken, writeAdminToken } from '../lib/store';
import { concentration, count, distance, minutes, relativeTime } from '../lib/format';

const PatternsChart = lazy(() => import('../components/admin/PatternsChart'));

const BANDS = [
  { value: '', label: 'All day' },
  { value: 'early', label: 'Early' },
  { value: 'am_peak', label: 'AM peak' },
  { value: 'midday', label: 'Midday' },
  { value: 'pm_peak', label: 'PM peak' },
  { value: 'evening', label: 'Evening' },
  { value: 'night', label: 'Night' },
];

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="panel p-3">
      <p className="label">{label}</p>
      <p className="tabular mt-1 font-display text-2xl leading-none">{value}</p>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
    </div>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <div className="panel mt-3 border-dashed p-6 text-center text-sm text-muted">{children}</div>
  );
}

/** A heading with a plain-language explanation behind a help icon. */
function PanelHeading({ title, note }: { title: string; note: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <h2 className="text-lg">{title}</h2>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-label={`What does ${title} show?`}
          title="What does this table show?"
          className="inline-flex h-4 w-4 shrink-0 items-center justify-center border border-border-strong text-[9px] leading-none text-muted hover:bg-sunken"
        >
          ?
        </button>
      </div>
      {open && (
        <p role="note" className="mt-1 max-w-xl text-[11px] leading-relaxed text-muted">
          {note}
        </p>
      )}
    </div>
  );
}

/** One place for the on-screen name of an area: neighbourhood, then the cell id. */
function AreaLabel({ area, cell }: { area?: string | null; cell: string }) {
  return (
    <span className="block">
      <span className="block text-sm">{area ?? 'Unnamed area'}</span>
      <span className="block font-mono text-[10px] leading-tight text-muted">{cell.slice(0, 9)}</span>
    </span>
  );
}

const INTERVENTION_LABELS: Record<string, string> = {
  new_route: 'Add a new route',
  higher_frequency: 'Run more services',
  first_last_mile: 'Improve the walk to transit',
  service_coverage: 'Reroute an existing service',
};

const STATUS_LABELS: Record<string, string> = {
  ok: 'Route returned',
  NO_ROUTE_WITH_MODES: 'No route with the chosen modes',
  NO_WALK_ACCESS: 'No safe walking access',
  OUT_OF_SERVICE_AREA: 'Outside the service area',
  CAR_NOT_ACCESSIBLE: 'Car cannot reach this address',
  DATA_UNAVAILABLE: 'Data unavailable at the time',
  SERVER_WARMING: 'Server warming up',
  RATE_LIMITED: 'Rate limited',
};

/**
 * Modes always arrive as an array from the API. MapLibre serialises feature
 * properties, so a cell that came back through the map can carry a JSON string;
 * reading `.map` on that string blanked the whole page.
 */
function modesOf(cell: HotspotCell): Array<{ mode: string; count: number }> {
  const raw: unknown = cell.modes;
  if (Array.isArray(raw)) return raw as Array<{ mode: string; count: number }>;
  if (typeof raw === 'string') {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as Array<{ mode: string; count: number }>) : [];
    } catch {
      return [];
    }
  }
  return [];
}

const MODE_LABELS: Record<string, string> = {
  walk: 'Walk',
  bus: 'Bus',
  metro: 'Metro',
  car: 'Car',
  transit: 'Public transport',
  none: 'No route',
};

export function AdminPage() {
  const [token, setToken] = useState<string | null>(() => readAdminToken());
  const [days, setDays] = useState(30);
  const [band, setBand] = useState('');
  const [mode, setMode] = useState('');
  const [tab, setTab] = useState('overview');
  const [selectedCell, setSelectedCell] = useState<HotspotCell | null>(null);
  const [tableView, setTableView] = useState(false);
  const queryClient = useQueryClient();

  // A sign-in from the header dialog must leave this screen without a reload.
  useEffect(() => onAdminTokenChange(setToken), []);

  const range = useMemo(() => {
    const to = new Date();
    const from = new Date(to.getTime() - days * 86_400_000);
    return { from: from.toISOString(), to: to.toISOString() };
  }, [days]);

  const query = useMemo(() => {
    const params = new URLSearchParams({ from: range.from, to: range.to });
    if (band) params.set('band', band);
    if (mode) params.set('mode', mode);
    return `?${params.toString()}`;
  }, [range, band, mode]);

  const summary = useQuery({
    queryKey: ['admin', 'summary', query],
    queryFn: () => api.summary(token!, query),
    enabled: Boolean(token),
  });
  const hotspots = useQuery({
    queryKey: ['admin', 'hotspots', query],
    queryFn: () => api.hotspots(token!, query),
    enabled: Boolean(token) && (tab === 'hotspots' || tab === 'insights' || tab === 'overview'),
  });
  const gaps = useQuery({
    queryKey: ['admin', 'gaps', query],
    queryFn: () => api.transitGaps(token!, query),
    enabled: Boolean(token) && tab === 'gaps',
  });
  const monitoring = useQuery({
    queryKey: ['admin', 'monitoring', query],
    queryFn: () => api.monitoringGaps(token!, query),
    enabled: Boolean(token) && tab === 'monitoring',
  });
  const patterns = useQuery({
    queryKey: ['admin', 'patterns', query],
    queryFn: () => api.patterns(token!, query),
    enabled: Boolean(token) && tab === 'patterns',
  });
  const insights = useQuery({
    queryKey: ['admin', 'insights', query],
    queryFn: () => api.insights(token!, query),
    enabled: Boolean(token) && tab === 'insights',
  });
  const system = useQuery({
    queryKey: ['admin', 'system'],
    queryFn: () => api.system(token!),
    enabled: Boolean(token) && tab === 'system',
    refetchInterval: 30_000,
  });

  const refresh = useMutation({
    mutationFn: () => api.refreshInsights(token!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'insights'] });
      queryClient.invalidateQueries({ queryKey: ['admin', 'hotspots'] });
    },
  });

  function handleError(error: unknown) {
    if (error instanceof ApiError && (error.message.includes('sign-in') || error.message.includes('expired'))) {
      writeAdminToken(null);
      setToken(null);
    }
  }

  if (!token) {
    return (
      <div className="min-h-[100dvh] bg-bg">
        <Header />
        <main className="mx-auto max-w-md px-4 pt-32">
          <h1 className="text-3xl">City dashboard</h1>
          <p className="mt-2 text-muted">
            Exposure hotspots, transit gaps and air-monitoring gaps for Bengaluru. Sign in with the admin
            account to view aggregated, anonymised journey data.
          </p>
          <div className="mt-4 flex gap-2">
            <AdminDialog
              trigger={
                <button type="button" className="btn btn-primary">
                  Sign in
                </button>
              }
            />
            <Link to="/" className="btn">
              Back to the planner
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const simulated = (summary.data?.simulatedShare ?? 0) > 0;
  const cells = hotspots.data?.cells ?? [];

  async function download(format: 'csv' | 'geojson') {
    if (!token) return;
    const response = await fetch(api.exportUrl(token, format, query), {
      headers: { authorization: `Bearer ${token}` },
    });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `zephyr-hotspots.${format === 'csv' ? 'csv' : 'geojson'}`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="min-h-[100dvh] bg-bg pb-14">
      <Header />
      <main className="mx-auto max-w-6xl px-3 pt-20 sm:px-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <Wordmark className="text-[10px] uppercase tracking-[0.22em] text-ink" />
            <h1 className="mt-1 text-2xl">City exposure dashboard</h1>
            <p className="max-w-2xl text-sm text-muted">
              Journeys made through the planner, grouped into small map areas about 500 m across so no
              individual trip can be identified. An area appears once at least {hotspots.data?.k ?? 5}{' '}
              journeys have passed through it. Exposure is the estimated PM2.5 people actually breathed on
              those journeys.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <select
              className="rounded-input border border-border bg-surface px-2 py-1.5"
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              aria-label="Date range"
            >
              <option value={7}>Last 7 days</option>
              <option value={30}>Last 30 days</option>
              <option value={90}>Last 90 days</option>
            </select>
            <select
              className="rounded-input border border-border bg-surface px-2 py-1.5"
              value={band}
              onChange={(event) => setBand(event.target.value)}
              aria-label="Time band"
            >
              {BANDS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              className="rounded-input border border-border bg-surface px-2 py-1.5"
              value={mode}
              onChange={(event) => setMode(event.target.value)}
              aria-label="Mode"
            >
              <option value="">All modes</option>
              <option value="walk">Walk</option>
              <option value="bus">Bus</option>
              <option value="metro">Metro</option>
              <option value="car">Car</option>
            </select>
            <button type="button" className="btn h-9 min-h-0" onClick={() => download('csv')}>
              <Download size={14} aria-hidden /> CSV
            </button>
            <button type="button" className="btn h-9 min-h-0" onClick={() => download('geojson')}>
              <Download size={14} aria-hidden /> GeoJSON
            </button>
          </div>
        </div>

        {summary.isError && <div className="mt-3"><ErrorNote error={summary.error} onAuth={() => handleError(summary.error)} /></div>}

        <Tabs.Root value={tab} onValueChange={setTab} className="mt-4">
          <Tabs.List className="flex flex-wrap gap-px border-b border-border-strong" aria-label="Dashboard sections">
            {[
              ['overview', 'Overview'],
              ['hotspots', 'Hotspots'],
              ['gaps', 'Transit gaps'],
              ['monitoring', 'Monitoring'],
              ['patterns', 'Patterns'],
              ['insights', 'Insights'],
              ['system', 'System'],
            ].map(([value, label]) => (
              <Tabs.Trigger
                key={value}
                value={value}
                className="px-2.5 py-2 text-[9.5px] uppercase tracking-[0.14em] text-muted transition-colors data-[state=active]:bg-[var(--text)] data-[state=active]:text-[var(--surface)]"
              >
                {label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>

          <Tabs.Content value="overview" className="pt-3">
            {summary.isLoading && <div className="skeleton mt-2 h-28 w-full" />}
            {summary.data && (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <Stat
                    label="Journeys analysed"
                    value={count(summary.data.journeys)}
                    note={`${Math.round(summary.data.simulatedShare * 100)}% are simulated test journeys`}
                  />
                  <Stat
                    label="Median pollution cut"
                    value={`${Math.round(summary.data.medianExposureReductionPct)}%`}
                    note="less PM2.5 inhaled than on the fastest route"
                  />
                  <Stat
                    label="Transit searches with no cleaner option"
                    value={`${Math.round(summary.data.noCleanTransitShare * 100)}%`}
                    note="of all public-transport searches"
                  />
                  <Stat
                    label="Model error against monitors"
                    value={summary.data.validation ? `±${summary.data.validation.mae} µg/m³` : '—'}
                    note={
                      summary.data.validation
                        ? `${summary.data.validation.nStations} monitors; lower is better`
                        : 'awaiting monitor data'
                    }
                  />
                </div>

                <div className="mt-3 grid gap-3 lg:grid-cols-2">
                  <div className="panel p-3">
                    <h2 className="text-lg">How people travelled</h2>
                    <table className="mt-2 w-full text-sm">
                      <thead className="text-left text-[9px] uppercase tracking-[0.14em] text-muted">
                        <tr>
                          <th className="py-1 font-medium">Mode</th>
                          <th className="py-1 font-medium">Journeys</th>
                          <th className="py-1 font-medium">Share</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.data.modeShares.map((row) => (
                          <tr key={row.mode} className="border-t border-border">
                            <td className="py-1">{MODE_LABELS[row.mode] ?? row.mode}</td>
                            <td className="tabular py-1">{count(row.count)}</td>
                            <td className="tabular py-1">{Math.round(row.share * 100)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="panel p-3">
                    <h2 className="text-lg">What happened to each search</h2>
                    <table className="mt-2 w-full text-sm">
                      <thead className="text-left text-[9px] uppercase tracking-[0.14em] text-muted">
                        <tr>
                          <th className="py-1 font-medium">Result</th>
                          <th className="py-1 text-right font-medium">Searches</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.data.statusCounts.map((row) => (
                          <tr key={row.status} className="border-t border-border">
                            <td className="py-1">{STATUS_LABELS[row.status] ?? row.status}</td>
                            <td className="tabular py-1 text-right">{count(row.count)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </Tabs.Content>

          <Tabs.Content value="hotspots" className="pt-3">
            <div className="grid gap-3 lg:grid-cols-[1fr_360px]">
              <div className="relative h-[420px] overflow-hidden rounded-card border border-border">
                <MapView
                  origin={null}
                  destination={null}
                  hotspots={cells}
                  onHotspotClick={(cell) => setSelectedCell(cell)}
                  compact
                />
              </div>
              <div className="panel max-h-[420px] overflow-y-auto p-3">
                <PanelHeading
                  title="Areas ranked by exposure burden"
                  note="Journeys are grouped into small map areas, not exact locations, to protect privacy. An area appears once at least 5 journeys have passed through it. Burden = average PM2.5 × journeys through the area, so it ranks where many people breathe polluted air, not only where the air is worst."
                />
                <p className="mt-1 text-xs text-muted">PM2.5 in µg/m³; burden is unitless.</p>
                <table className="mt-2 w-full text-sm">
                  <thead className="text-left text-[9px] uppercase tracking-[0.14em] text-muted">
                    <tr>
                      <th className="py-1 font-medium">Area</th>
                      <th className="py-1 text-right font-medium">Journeys</th>
                      <th className="py-1 text-right font-medium">
                        Avg PM2.5 <span className="normal-case">(µg/m³)</span>
                      </th>
                      <th className="py-1 text-right font-medium">Burden</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cells.slice(0, 40).map((cell) => (
                      <tr
                        key={cell.cell}
                        className="cursor-pointer border-t border-border hover:bg-sunken"
                        onClick={() => setSelectedCell(cell)}
                      >
                        <td className="py-1">
                          <AreaLabel area={cell.area} cell={cell.cell} />
                        </td>
                        <td className="tabular py-1 text-right">{count(cell.journeys)}</td>
                        <td className="tabular py-1 text-right">{cell.avgPm25}</td>
                        <td className="tabular py-1 text-right">{count(cell.burden)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {cells.length === 0 && (
                  <p className="mt-3 text-sm text-muted">
                    No area has enough journeys to report in this range yet.
                  </p>
                )}
              </div>
            </div>

            {selectedCell && (
              <div className="panel mt-3 p-3">
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="text-lg">{selectedCell.area ?? 'Unnamed area'}</h2>
                    <p className="text-sm text-muted">
                      Area {selectedCell.cell.slice(0, 9)} · {count(selectedCell.journeys)} journeys ·{' '}
                      {concentration(selectedCell.avgPm25)} · {selectedCell.band}
                    </p>
                  </div>
                  <button type="button" className="btn h-8 min-h-0 text-xs" onClick={() => setSelectedCell(null)}>
                    Close
                  </button>
                </div>
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <div>
                    <h3 className="label">Modes in this cell</h3>
                    <ul className="mt-1 text-sm">
                      {modesOf(selectedCell).map((entry) => (
                        <li key={entry.mode} className="data-row">
                          <span className="capitalize">{entry.mode}</span>
                          <span className="tabular">{entry.count}</span>
                        </li>
                      ))}
                      {modesOf(selectedCell).length === 0 && (
                        <li className="text-sm text-muted">No mode recorded for this area.</li>
                      )}
                    </ul>
                  </div>
                  <div>
                    <h3 className="label">Insight</h3>
                    {(() => {
                      const insight = insights.data?.insights.find((entry) => entry.cell === selectedCell.cell);
                      if (!insight) return <p className="mt-1 text-sm text-muted">Open the Insights tab to generate cards for top cells.</p>;
                      return (
                        <div className="mt-1 text-sm">
                          <p>{insight.summary}</p>
                          <ul className="mt-1 list-disc pl-4 text-xs text-muted">
                            {insight.contributors.map((contributor, index) => (
                              <li key={index}>{contributor.label}</li>
                            ))}
                          </ul>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>
            )}
          </Tabs.Content>

          <Tabs.Content value="gaps" className="pt-3">
            {gaps.isLoading && <div className="skeleton h-32 w-full" />}
            {gaps.data && gaps.data.gaps.length === 0 && (
              <Empty>No area needed a car or failed to find a public-transport route in this range.</Empty>
            )}
            {gaps.data && gaps.data.gaps.length > 0 && (
              <div className="panel p-2">
                <div className="px-1 pb-1">
                  <PanelHeading
                    title="Where public transport did not work"
                    note="Each area is a small map cell, not an exact location. Journeys are counted here when no transit route existed or when the traveller chose to drive despite asking for transit. The suggested action follows from how far the nearest stop is and how often it runs."
                  />
                  <p className="mt-1 text-xs text-muted">
                    Journeys that needed a car, or had no public-transport route at all, in this period.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-[9px] uppercase tracking-[0.14em] text-muted">
                      <tr>
                        <th className="p-2 font-medium">Area</th>
                        <th className="p-2 text-right font-medium">Journeys</th>
                        <th className="p-2 text-right font-medium">No transit route</th>
                        <th className="p-2 text-right font-medium">Drove instead</th>
                        <th className="p-2 text-right font-medium">Nearest bus stop</th>
                        <th className="p-2 text-right font-medium">Nearest metro</th>
                        <th className="p-2 text-right font-medium">Bus every</th>
                        <th className="p-2 font-medium">Suggested action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gaps.data.gaps.map((gap) => (
                        <tr key={gap.cell} className="border-t border-border align-top">
                          <td className="p-2">
                            <AreaLabel area={gap.area} cell={gap.cell} />
                          </td>
                          <td className="tabular p-2 text-right">{count(gap.journeys)}</td>
                          <td className="tabular p-2 text-right">{gap.failedJourneys}</td>
                          <td className="tabular p-2 text-right">{gap.carOnlyJourneys}</td>
                          <td className="tabular p-2 text-right">
                            {gap.nearestBusM === null ? '—' : distance(gap.nearestBusM)}
                          </td>
                          <td className="tabular p-2 text-right">
                            {gap.nearestMetroM === null ? '—' : distance(gap.nearestMetroM)}
                          </td>
                          <td className="tabular p-2 text-right">
                            {gap.busHeadwayMin === null ? '—' : minutes(gap.busHeadwayMin)}
                          </td>
                          <td className="max-w-[320px] p-2">
                            <span className="border border-border-strong px-1.5 py-0.5 text-[9.5px] uppercase tracking-[0.1em]">
                              {INTERVENTION_LABELS[gap.intervention] ?? gap.intervention}
                            </span>
                            <p className="mt-1 text-xs text-muted">{gap.reason}</p>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Tabs.Content>

          <Tabs.Content value="monitoring" className="pt-3">
            {monitoring.isLoading && <div className="skeleton h-32 w-full" />}
            {monitoring.data && monitoring.data.gaps.length === 0 && (
              <Empty>
                Every busy area already has a monitor close enough to explain its readings in this range.
              </Empty>
            )}
            {monitoring.data && monitoring.data.gaps.length > 0 && (
              <div className="panel p-2">
                <div className="px-1 pb-1">
                  <PanelHeading
                    title="Where to put the next monitor"
                    note="Coverage is how much of the pollution estimate in an area is explained by nearby official monitors; below half means the figure is mostly modelled. Priority combines how many journeys pass through with how weak that coverage is. The suggested site is the centre of the area."
                  />
                  <p className="mt-1 text-xs text-muted">
                    Busy areas where the nearest official monitor is far away, ranked by journeys × missing
                    coverage.
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-[9px] uppercase tracking-[0.14em] text-muted">
                      <tr>
                        <th className="p-2 font-medium">Area</th>
                        <th className="p-2 text-right font-medium">Journeys</th>
                        <th className="p-2 text-right font-medium">Monitor coverage</th>
                        <th className="p-2 text-right font-medium">Nearest monitor</th>
                        <th className="p-2 font-medium">Suggested monitor site</th>
                        <th className="p-2 text-right font-medium">Priority</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monitoring.data.gaps.map((gap) => (
                        <tr key={gap.cell} className="border-t border-border align-top">
                          <td className="p-2">
                            <AreaLabel area={gap.area} cell={gap.cell} />
                          </td>
                          <td className="tabular p-2 text-right">{count(gap.journeys)}</td>
                          <td className="tabular p-2 text-right">
                            {Math.round(gap.stationCoverage * 100)}%
                          </td>
                          <td className="tabular p-2 text-right">
                            {gap.nearestStationM === null ? '—' : distance(gap.nearestStationM)}
                          </td>
                          <td className="p-2">
                            <span className="block text-sm">{gap.area ?? 'Cell centre'}</span>
                            <span className="block font-mono text-[10px] text-muted">
                              {gap.suggestedLat.toFixed(4)}, {gap.suggestedLon.toFixed(4)}
                            </span>
                          </td>
                          <td className="tabular p-2 text-right">{count(gap.priority)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </Tabs.Content>

          <Tabs.Content value="patterns" className="pt-3">
            {patterns.isLoading && <div className="skeleton h-56 w-full" />}
            {patterns.data && (
              <div className="panel p-3">
                <div className="mb-2 flex justify-end">
                  <button type="button" className="btn h-8 min-h-0 text-xs" onClick={() => setTableView(!tableView)}>
                    {tableView ? 'View as chart' : 'View as table'}
                  </button>
                </div>
                {tableView ? (
                  <table className="w-full text-sm">
                    <thead className="text-left text-[9px] uppercase tracking-[0.14em] text-muted">
                      <tr>
                        <th className="p-2 font-medium">Time of day</th>
                        <th className="p-2 font-medium">Hours (IST)</th>
                        <th className="p-2 text-right font-medium">Journeys</th>
                        <th className="p-2 text-right font-medium">
                          Avg PM2.5 <span className="normal-case">(µg/m³)</span>
                        </th>
                        <th className="p-2 text-right font-medium">Avg trip (min)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {patterns.data.bands.map((row) => (
                        <tr key={row.band} className="border-t border-border">
                          <td className="p-2">
                            {BANDS.find((option) => option.value === row.band)?.label ?? row.band}
                          </td>
                          <td className="p-2">
                            {row.hourStart}:00–{row.hourEnd}:00
                          </td>
                          <td className="tabular p-2 text-right">{count(row.journeys)}</td>
                          <td className="tabular p-2 text-right">{row.avgPm25}</td>
                          <td className="tabular p-2 text-right">{row.avgMinutes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <Suspense fallback={<div className="skeleton h-56 w-full" />}>
                    <PatternsChart data={patterns.data} />
                  </Suspense>
                )}
              </div>
            )}
          </Tabs.Content>

          <Tabs.Content value="insights" className="pt-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="max-w-2xl text-sm text-muted">
                Only areas worse than "Good" appear here, worst band first. Each card names the likely
                contributors and what to check. Contributors are hypotheses drawn from road type, weather
                and traffic, not proven causes.
              </p>
              <button
                type="button"
                className="btn h-9 min-h-0 gap-1.5 text-sm"
                onClick={() => refresh.mutate()}
                disabled={refresh.isPending}
              >
                <RefreshCw size={14} className={refresh.isPending ? 'animate-spin' : ''} aria-hidden />
                {refresh.isPending ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
            {insights.isLoading && <div className="skeleton h-40 w-full" />}
            {insights.isError && (
              <div className="mb-2">
                <ErrorNote error={insights.error} onAuth={() => handleError(insights.error)} />
              </div>
            )}
            {insights.data && insights.data.insights.length === 0 && (
              <Empty>
                Every area with enough journeys was in the Good band for this range, so there is nothing
                to flag. Areas worse than Good appear here once at least 5 journeys have passed through
                them.
              </Empty>
            )}
            <div className="grid gap-2 sm:grid-cols-2">
              {insights.data?.insights.map((insight) => (
                <article key={insight.cell} className="panel p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-base leading-tight">
                        {insight.area ?? insight.evidence.area ?? 'Unnamed area'}
                      </h2>
                      <p className="text-[11px] text-muted">
                        {insight.evidence.band} · {insight.evidence.timeBand} · area{' '}
                        {insight.cell.slice(0, 9)}
                      </p>
                    </div>
                    <span className="shrink-0 border border-border-strong px-1.5 py-0.5 text-[9.5px] uppercase tracking-[0.1em] text-muted">
                      {insight.status === 'ok' ? 'AI summary' : 'Rule-based summary'}
                    </span>
                  </div>
                  <p className="mt-2 text-sm">{insight.summary}</p>
                  <h3 className="label mt-2">Likely contributors</h3>
                  {insight.contributors.length > 0 ? (
                    <ul className="mt-1 flex flex-wrap gap-1">
                      {insight.contributors.map((contributor, index) => (
                        <li
                          key={index}
                          className="border border-border-strong bg-accent-soft px-1.5 py-0.5 text-[10px]"
                          title={contributor.evidenceKeys.join(', ')}
                        >
                          {contributor.label}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-xs text-muted">
                      Not enough data near this area to identify a specific cause.
                    </p>
                  )}
                  {insight.caveats.length > 0 && (
                    <>
                      <h3 className="label mt-2">What limits this reading</h3>
                      <ul className="mt-1 list-disc pl-4 text-xs text-muted">
                        {insight.caveats.map((caveat, index) => (
                          <li key={index}>{caveat}</li>
                        ))}
                      </ul>
                    </>
                  )}
                  <h3 className="label mt-2">Suggested checks</h3>
                  <ul className="mt-1 list-disc pl-4 text-xs text-muted">
                    {insight.suggestions.map((suggestion, index) => (
                      <li key={index}>{suggestion}</li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
            {insights.data && (
              <p className="mt-2 text-xs text-muted">
                LLM calls left today: {insights.data.llmBudgetLeft}. Cards fall back to deterministic text when
                the model is unavailable.
              </p>
            )}
          </Tabs.Content>

          <Tabs.Content value="system" className="pt-3">
            {system.data && (
              <div className="panel p-3">
                <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                  <div className="data-row"><span>Uptime</span><span className="tabular">{minutes(system.data.uptimeSeconds / 60)}</span></div>
                  <div className="data-row"><span>RSS</span><span className="tabular">{system.data.rssMb} MB</span></div>
                  <div className="data-row"><span>Version</span><span className="tabular">{system.data.version}</span></div>
                  <div className="data-row"><span>Model</span><span className="tabular">{system.data.modelVersion}</span></div>
                  <div className="data-row"><span>Route latency p50</span><span className="tabular">{system.data.latency.p50} ms</span></div>
                  <div className="data-row"><span>Route latency p95</span><span className="tabular">{system.data.latency.p95} ms</span></div>
                  <div className="data-row"><span>LLM calls today</span><span className="tabular">{system.data.llmCallsToday}</span></div>
                  <div className="data-row"><span>Journeys recorded today</span><span className="tabular">{count(system.data.journeysRecorded)}</span></div>
                </div>
                <h2 className="mt-3 text-lg">Upstreams</h2>
                <table className="mt-1 w-full text-sm">
                  <tbody>
                    {system.data.upstream.map((upstream) => (
                      <tr key={upstream.name} className="border-t border-border">
                        <td className="py-1">{upstream.name}</td>
                        <td className="py-1">
                          <span
                            className="border border-border-strong px-1.5 py-0.5 text-[9px] uppercase tracking-[0.1em]"
                            style={{
                              background:
                                upstream.status === 'ok'
                                  ? 'var(--primary-soft)'
                                  : upstream.status === 'unconfigured' || upstream.status === 'disabled'
                                    ? 'var(--surface-sunken)'
                                    : 'var(--accent-soft)',
                            }}
                          >
                            {upstream.status}
                          </span>
                        </td>
                        <td className="py-1 text-right text-xs text-muted">
                          {upstream.updatedAt ? relativeTime(upstream.updatedAt) : (upstream.detail ?? '')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Tabs.Content>
        </Tabs.Root>
      </main>

      <footer className="fixed inset-x-0 bottom-0 z-20 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-surface px-3 py-1.5 text-[11px] text-muted">
        <span>
          Data {relativeTime(summary.data?.dataAsOf ?? null)}
          {readAdminToken() ? ' · read-only viewer' : ''}
        </span>
        <span className="flex items-center gap-3">
          {simulated && (
            <span className="border border-border-strong px-1.5 py-0.5 text-[9px] uppercase tracking-[0.12em]">Simulated data</span>
          )}
          {summary.data?.validation && (
            <span>
              Model error vs {summary.data.validation.nStations} monitors: ±{summary.data.validation.mae}{' '}
              µg/m³
            </span>
          )}
          <button
            type="button"
            className="underline decoration-border underline-offset-2"
            onClick={() => {
              writeAdminToken(null);
              setToken(null);
            }}
          >
            Sign out
          </button>
        </span>
      </footer>
    </div>
  );
}

function ErrorNote({ error, onAuth }: { error: Error | null; onAuth: () => void }) {
  return (
    <div className="rounded-card border border-border bg-accent-soft px-3 py-2 text-sm" role="alert">
      {error instanceof ApiError ? error.message : 'Could not load dashboard data.'}{' '}
      <button type="button" className="underline" onClick={onAuth}>
        Retry sign-in
      </button>
    </div>
  );
}

export type { HotspotsResponse };
