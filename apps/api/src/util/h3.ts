import { latLngToCell, cellToLatLng } from 'h3-js';
import { model } from '../config/model.js';

/**
 * Only coarse H3 cells are ever stored. Raw coordinates live in the request,
 * never in the database.
 */
export function cellFor(lat: number, lon: number, resolution = 8): string {
  return latLngToCell(lat, lon, resolution);
}

export function cellCenter(cell: string): { lat: number; lon: number } {
  const [lat, lon] = cellToLatLng(cell);
  return { lat, lon };
}

export function insideService(lat: number, lon: number): boolean {
  const [minLon, minLat, maxLon, maxLat] = model.service.bbox;
  return lon >= minLon && lon <= maxLon && lat >= minLat && lat <= maxLat;
}
