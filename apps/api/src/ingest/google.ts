import { randomUUID } from 'node:crypto';
import { env, upstreamUrls } from '../config/env.js';
import { model } from '../config/model.js';
import { TtlCache } from '../util/cache.js';
import { breakerFor } from '../util/breaker.js';
import { fetchJson } from '../util/http.js';
import { logger } from '../util/logger.js';
import type { GeocodeResult } from '@zephyr/shared';

/**
 * Google Places API (New) Autocomplete, used as the primary place provider.
 *
 * Autocomplete returns the structured `mainText` / `secondaryText` pair, which is
 * what people read in a list ("KFC" / "Brigade Road, Bengaluru"). Coordinates come
 * from a Place Details lookup on the same session token. The key stays server-side;
 * the browser receives only labels and coordinates. Any failure (bad key, referrer
 * restriction, quota) returns an empty list so the caller can fall through to Photon.
 */

interface AutocompleteSuggestion {
  placePrediction?: {
    placeId?: string;
    text?: { text?: string };
    structuredFormat?: {
      mainText?: { text?: string };
      secondaryText?: { text?: string };
    };
    types?: string[];
  };
}

interface AutocompleteResponse {
  suggestions?: AutocompleteSuggestion[];
  error?: { message?: string; status?: string };
}

interface PlaceDetails {
  displayName?: { text?: string };
  shortFormattedAddress?: string;
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  types?: string[];
  error?: { message?: string; status?: string };
}

const cache = new TtlCache<GeocodeResult[]>(5 * 60_000, 400);

/** Places will not accept a session token that is not a UUID. */
function sessionOf(token?: string): string {
  return token && /^[0-9a-f-]{36}$/i.test(token) ? token : randomUUID();
}

export function googlePlacesConfigured(): boolean {
  return env.PLACES_PROVIDER === 'google' && Boolean(env.GOOGLE_MAPS_API_KEY);
}

export async function googlePlacesSearch(
  query: string,
  limit = 6,
  sessionToken?: string,
): Promise<GeocodeResult[]> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2 || !googlePlacesConfigured()) return [];
  const key = `g:${normalized}:${limit}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
  // Bias, do not clip: a point just outside the bbox is still a useful answer, and a
  // hard bbox filter is what made well-known places "missing" from the old results.
  const pad = 0.08;
  const centerLat = (minLat + maxLat) / 2;
  const centerLon = (minLon + maxLon) / 2;
  const breaker = breakerFor('google-places', 3, 60_000);
  const session = sessionOf(sessionToken);

  try {
    const results = await breaker.run(async () => {
      const autocomplete = await fetchJson<AutocompleteResponse>(
        `${upstreamUrls.googlePlaces}/places:autocomplete`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': env.GOOGLE_MAPS_API_KEY!,
          },
          body: JSON.stringify({
            input: query,
            languageCode: 'en',
            includedRegionCodes: ['in'],
            locationBias: {
              circle: { center: { latitude: centerLat, longitude: centerLon }, radius: 45_000 },
            },
          }),
        },
      );
      if (autocomplete.error) {
        throw new Error(autocomplete.error.message ?? autocomplete.error.status);
      }

      const predictions = (autocomplete.suggestions ?? [])
        .map((suggestion) => suggestion.placePrediction)
        .filter((prediction): prediction is NonNullable<typeof prediction> =>
          Boolean(prediction?.placeId),
        )
        .slice(0, Math.min(10, Math.max(1, limit)));

      // Coordinates need a details call per prediction. Sessions keep the pair billed once.
      const details = await Promise.all(
        predictions.map((prediction) =>
          fetchJson<PlaceDetails>(
            `${upstreamUrls.googlePlaces}/places/${encodeURIComponent(prediction.placeId!)}` +
              `?sessionToken=${encodeURIComponent(session)}&languageCode=en`,
            {
              headers: {
                'x-goog-api-key': env.GOOGLE_MAPS_API_KEY!,
                'x-goog-fieldmask':
                  'id,displayName,shortFormattedAddress,formattedAddress,location,types',
              },
            },
          ).catch(() => null),
        ),
      );

      const out: GeocodeResult[] = [];
      predictions.forEach((prediction, index) => {
        const detail = details[index];
        const lat = detail?.location?.latitude;
        const lon = detail?.location?.longitude;
        if (typeof lat !== 'number' || typeof lon !== 'number') return;
        if (
          lat < minLat - pad ||
          lat > maxLat + pad ||
          lon < minLon - pad ||
          lon > maxLon + pad
        ) {
          return;
        }
        const main =
          detail?.displayName?.text?.trim() ||
          prediction.structuredFormat?.mainText?.text?.trim() ||
          prediction.text?.text?.trim() ||
          '';
        const secondary =
          detail?.shortFormattedAddress?.trim() ||
          prediction.structuredFormat?.secondaryText?.text?.trim() ||
          '';
        // A short, human label: the establishment or road name, not a full address.
        const label = main || secondary;
        if (!label) return;
        out.push({
          label,
          secondary: secondary && secondary !== label ? secondary : undefined,
          lat,
          lon,
          kind: detail?.types?.[0] ?? prediction.types?.[0],
        });
      });
      return out;
    });
    cache.set(key, results);
    return results;
  } catch (error) {
    logger.warn(
      { error: error instanceof Error ? error.message : error },
      'google places autocomplete failed; falling back to photon',
    );
    return [];
  }
}
