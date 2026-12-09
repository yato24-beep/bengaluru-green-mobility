const numberFormat = new Intl.NumberFormat('en-IN');

export function minutes(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  if (rounded < 60) return `${rounded} min`;
  const hours = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function distance(metres: number): string {
  if (!Number.isFinite(metres)) return '—';
  if (metres < 1000) return `${Math.round(metres / 10) * 10} m`;
  return `${(metres / 1000).toFixed(metres >= 10_000 ? 0 : 1)} km`;
}

export function concentration(value: number): string {
  return `${Math.round(value * 10) / 10} µg/m³`;
}

export function percent(value: number): string {
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded}%`;
}

export function relativeTime(iso: string | null): string {
  if (!iso) return 'unknown';
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return 'unknown';
  const mins = Math.round(diff / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

export function count(value: number): string {
  return numberFormat.format(value);
}

export function bandColor(band: string): string {
  switch (band) {
    case 'Good':
      return 'var(--ramp-1)';
    case 'Satisfactory':
      return 'var(--ramp-2)';
    case 'Moderate':
      return 'var(--ramp-3)';
    case 'Poor':
      return 'var(--ramp-4)';
    case 'Very Poor':
      return 'var(--ramp-5)';
    case 'Severe':
      return 'var(--ramp-6)';
    default:
      return 'var(--text-muted)';
  }
}

export const MODE_COLORS: Record<string, string> = {
  walk: 'var(--mode-walk)',
  bus: 'var(--mode-bus)',
  metro: 'var(--mode-metro)',
  car: 'var(--mode-car)',
};
