import { googlePlacesConfigured, googlePlacesSearch } from '../ingest/google.js';
import { geocode as photonGeocode, reverseGeocode as photonReverse } from '../ingest/photon.js';
import type { GeocodeResult } from '@zephyr/shared';

/**
 * Place search with one provider switch (`PLACES_PROVIDER`).
 * Google is primary; an empty answer or any error falls through to Photon, so
 * search keeps working when the key is missing, restricted or out of quota.
 */
export async function geocode(
  query: string,
  limit = 6,
  sessionToken?: string,
): Promise<GeocodeResult[]> {
  if (googlePlacesConfigured()) {
    const hits = await googlePlacesSearch(query, limit, sessionToken);
    if (hits.length > 0) return hits;
  }
  return photonGeocode(query, limit);
}

/** Reverse geocoding stays on Photon; it is not worth a billed Places lookup. */
export async function reverseGeocode(lat: number, lon: number): Promise<GeocodeResult | null> {
  return photonReverse(lat, lon);
}

export const placeProvider = (): 'google' | 'photon' =>
  googlePlacesConfigured() ? 'google' : 'photon';
