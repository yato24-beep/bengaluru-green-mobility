import type { ServiceCalendarEntry } from '../graph/bundle.types';

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

export type KolkataTimeContext = {
  /** YYYY-MM-DD in Asia/Kolkata */
  dateStr: string;
  /** Yesterday YYYY-MM-DD in Asia/Kolkata (for >24:00 previous-day GTFS trips) */
  prevDateStr: string;
  /** Seconds since today's 00:00:00 IST (0..86399) */
  secOfDay: number;
  /** Epoch ms of today's 00:00:00 IST */
  midnightEpochMs: number;
};

/**
 * Parses an ISO timestamp into Asia/Kolkata date, previous date, and seconds since midnight.
 */
export function parseKolkataTime(isoTimestamp: string): KolkataTimeContext | null {
  const epochMs = Date.parse(isoTimestamp);
  if (!Number.isFinite(epochMs)) return null;

  const istMs = epochMs + IST_OFFSET_MS;
  const d = new Date(istMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = d.getUTCSeconds();

  const dateStr = formatYmd(year, month + 1, day);
  const prevDate = new Date(Date.UTC(year, month, day - 1));
  const prevDateStr = formatYmd(
    prevDate.getUTCFullYear(),
    prevDate.getUTCMonth() + 1,
    prevDate.getUTCDate()
  );

  const secOfDay = hours * 3600 + minutes * 60 + seconds;
  const midnightEpochMs = Date.UTC(year, month, day) - IST_OFFSET_MS;

  return { dateStr, prevDateStr, secOfDay, midnightEpochMs };
}

function formatYmd(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * Formats seconds relative to `midnightEpochMs` as an Asia/Kolkata ISO-8601 string.
 */
export function formatKolkataIso(midnightEpochMs: number, secFromMidnight: number): string {
  const epochMs = midnightEpochMs + secFromMidnight * 1000;
  const ist = new Date(epochMs + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  const hh = String(ist.getUTCHours()).padStart(2, '0');
  const mm = String(ist.getUTCMinutes()).padStart(2, '0');
  const ss = String(ist.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}+05:30`;
}

/**
 * Returns true if the GTFS service is active on `dateStr` (YYYY-MM-DD),
 * accounting for calendar_dates addedDates and removedDates exceptions.
 */
export function isServiceActive(service: ServiceCalendarEntry, dateStr: string): boolean {
  if (service.removedDates.includes(dateStr)) {
    return false;
  }
  if (service.addedDates.includes(dateStr)) {
    return true;
  }
  if (dateStr < service.startDate || dateStr > service.endDate) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return false;
  // JS getUTCDay(): 0 = Sun, 1 = Mon .. 6 = Sat -> map to [Mon..Sun] index 0..6
  const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const weekdayIdx = (utcDay + 6) % 7;
  return service.weekdays[weekdayIdx] ?? false;
}

export function buildActiveServiceSet(
  services: ServiceCalendarEntry[],
  dateStr: string
): Uint8Array {
  const active = new Uint8Array(services.length);
  for (const svc of services) {
    if (isServiceActive(svc, dateStr)) {
      active[svc.serviceIdx] = 1;
    }
  }
  return active;
}
