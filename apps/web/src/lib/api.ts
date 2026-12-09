import type {
  AdminSummary,
  AdminToken,
  AirField,
  Confidence,
  ErrorCode,
  GapsResponse,
  GeocodeResult,
  HotspotsResponse,
  InsightsResponse,
  Meta,
  MonitoringGapsResponse,
  PatternsResponse,
  RouteResponse,
  StationFeatureCollection,
  SystemInfo,
} from '@zephyr/shared';

const BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? 'http://127.0.0.1:8080';

export class ApiError extends Error {
  constructor(
    readonly code: ErrorCode | 'NETWORK',
    message: string,
    readonly hint?: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init: RequestInit = {}, retries = 2): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set('content-type', 'application/json');
  let lastError: ApiError | null = null;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(`${BASE}${path}`, { ...init, headers });
      const raw = await response.text();
      const payload = raw ? JSON.parse(raw) : null;
      if (!response.ok) {
        const code = (payload?.error?.code as ErrorCode) ?? 'INTERNAL_ERROR';
        const error = new ApiError(code, payload?.error?.message ?? 'Request failed', payload?.error?.hint, payload?.error?.retryable);
        if (response.status === 503 && error.retryable) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
          continue;
        }
        throw error;
      }
      return payload as T;
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.code === 'SERVER_WARMING' && attempt < retries) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
          continue;
        }
        throw error;
      }
      lastError = new ApiError('NETWORK', 'The server could not be reached.', 'Check your connection and try again.', true);
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
      }
    }
  }
  throw lastError ?? new ApiError('NETWORK', 'Request failed');
}

export interface RouteRequestBody {
  origin: { lat: number; lon: number; label?: string };
  destination: { lat: number; lon: number; label?: string };
  modes: Array<'bus' | 'metro' | 'car'>;
  departAt?: string;
}

export const api = {
  meta: () => request<Meta>('/api/meta'),
  geocode: (q: string, limit = 6, session?: string) =>
    request<GeocodeResult[]>(
      `/api/geocode?q=${encodeURIComponent(q)}&limit=${limit}${
        session ? `&session=${encodeURIComponent(session)}` : ''
      }`,
      {},
      0,
    ),
  reverse: (lat: number, lon: number) =>
    request<GeocodeResult>(`/api/reverse?lat=${lat}&lon=${lon}`, {}, 0),
  route: (body: RouteRequestBody) =>
    request<RouteResponse>('/api/route', { method: 'POST', body: JSON.stringify(body) }),
  stations: () => request<StationFeatureCollection>('/api/air/stations'),
  field: () => request<AirField>('/api/air/field'),
  validation: () => request<{ nStations: number; mae: number; rmse: number; bias: number }>('/api/validation'),

  login: (username: string, password: string) =>
    request<AdminToken>('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  summary: (token: string, query: string) =>
    request<AdminSummary>(`/api/admin/summary${query}`, auth(token)),
  hotspots: (token: string, query: string) =>
    request<HotspotsResponse>(`/api/admin/hotspots${query}`, auth(token)),
  transitGaps: (token: string, query: string) =>
    request<GapsResponse>(`/api/admin/transit-gaps${query}`, auth(token)),
  monitoringGaps: (token: string, query: string) =>
    request<MonitoringGapsResponse>(`/api/admin/monitoring-gaps${query}`, auth(token)),
  patterns: (token: string, query: string) =>
    request<PatternsResponse>(`/api/admin/patterns${query}`, auth(token)),
  insights: (token: string, query: string) =>
    request<InsightsResponse>(`/api/admin/insights${query}`, auth(token)),
  refreshInsights: (token: string) =>
    request<InsightsResponse>('/api/admin/insights/refresh', { ...auth(token), method: 'POST' }),
  system: (token: string) => request<SystemInfo>('/api/admin/system', auth(token)),
  exportUrl: (token: string, format: 'csv' | 'geojson', query: string) =>
    `${BASE}/api/admin/export${query}&format=${format}`,
};

function auth(token: string): RequestInit {
  return { headers: { authorization: `Bearer ${token}` } };
}

export type ConfidenceLevel = Confidence['level'];
export { BASE as API_BASE_URL };
