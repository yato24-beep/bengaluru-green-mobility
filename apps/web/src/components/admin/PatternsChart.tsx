import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { PatternsResponse } from '@zephyr/shared';

export default function PatternsChart({ data }: { data: PatternsResponse }) {
  const rows = data.bands.map((band) => ({
    band: band.band.replace('_', ' '),
    journeys: band.journeys,
    pm25: band.avgPm25,
  }));

  return (
    <div>
      <div className="h-56 w-full" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 8, bottom: 4, left: -18 }}>
            <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="band" tick={{ fontSize: 11, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
            <Tooltip
              contentStyle={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                fontSize: 12,
                color: 'var(--text)',
              }}
            />
            <Bar dataKey="journeys" fill="var(--primary)" radius={[4, 4, 0, 0]} name="Journeys" />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-xs text-muted">
        Journeys by time band. Average estimated PM2.5 per band:{' '}
        {data.bands.map((band) => `${band.band} ${band.avgPm25}`).join(' · ')}
      </p>
    </div>
  );
}
