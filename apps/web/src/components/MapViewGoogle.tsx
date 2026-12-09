import { useEffect, useRef, useState } from 'react';
import type { AirField, Route, StationFeatureCollection } from '@zephyr/shared';
import type { Place } from '../lib/store';
import { useTheme } from '../lib/theme';
import { bandColor, relativeTime } from '../lib/format';
import { fieldImage } from './MapView';
import { loadGoogleMaps } from '../lib/googleMaps';

type GMap = any;

const KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) ?? '';
const SERVICE_CENTER = { lat: 12.9716, lng: 77.5946 };

/** Same ~7 km panning allowance as the fallback map, so both feel equally free. */
const BOUNDS_BUFFER = 0.07;
const STEP_COLORS = ['#1d5fbf', '#7a3fa0', '#9c6408', '#2c6b45', '#ac3914'];

/** Air overlay opacity by zoom: fades out as the streets take over. */
function airOpacity(zoom: number): number {
  if (zoom >= 14.2) return 0;
  if (zoom >= 13) return 0.3;
  if (zoom >= 11.5) return 0.44;
  return 0.5;
}

const LIGHT_STYLE: unknown[] = [
  { elementType: 'geometry', stylers: [{ color: '#efe9db' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#3c3a32' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#efe9db' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.neighborhood', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#dce4c8' }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#e9e2d2' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#b9d3d6' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#f0dfc4' }] },
  {
    featureType: 'road.highway',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#d8c6a4' }],
  },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#faf6ea' }] },
  {
    featureType: 'road.arterial',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#d6cfbd' }],
  },
  { featureType: 'road.local', elementType: 'geometry', stylers: [{ color: '#fbf8ee' }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#c9c1ad' }] },
];

const DARK_STYLE: unknown[] = [
  { elementType: 'geometry', stylers: [{ color: '#16160f' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#c9c3b2' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#16160f' }] },
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.neighborhood', stylers: [{ visibility: 'off' }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#1c2417' }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#1a1a13' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#12262b' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#3a3325' }] },
  {
    featureType: 'road.highway',
    elementType: 'geometry.stroke',
    stylers: [{ color: '#241f16' }],
  },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#2a2920' }] },
  { featureType: 'road.local', elementType: 'geometry', stylers: [{ color: '#22211a' }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#3a372b' }] },
];

const MODE_COLOR: Record<string, string> = {
  // Mirrors --mode-* in tokens.css (light values; the map does not re-theme lines).
  walk: '#625c4e',
  bus: '#1d5fbf',
  metro: '#7a3fa0',
  car: '#9c6408',
};

interface Props {
  routes?: Route[];
  activeIndex?: number;
  onSelectRoute?: (index: number) => void;
  origin: Place | null;
  destination: Place | null;
  onMapClick?: (lat: number, lon: number) => void;
  onPinMove?: (kind: 'origin' | 'destination', lat: number, lon: number) => void;
  stations?: StationFeatureCollection | null;
  field?: AirField | null;
  showAirField?: boolean;
  compact?: boolean;
  desktopPanelWidth?: number;
  bottomInset?: number;
  onError?: () => void;
}

function pinSvg(kind: 'origin' | 'destination'): string {
  if (kind === 'origin') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22"><circle cx="11" cy="11" r="9" fill="none" stroke="#ffffff" stroke-width="4"/><circle cx="11" cy="11" r="7" fill="#2f7d5b"/></svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="26" height="34" viewBox="0 0 26 34"><path d="M13 32c6-8 9.5-13 9.5-18.5A9.5 9.5 0 1 0 3.5 13.5C3.5 19 7 24 13 32Z" fill="#b2542f" stroke="#ffffff" stroke-width="2.5"/><path d="M9 12.5h8l-2.4 2.5 2.4 2.5H9z" fill="#ffffff"/></svg>`;
}

/**
 * Google Maps basemap. Routes, stops and the air field still come from our API;
 * Google only supplies tiles and the camera. Any load failure calls onError so
 * the caller can fall back to the MapLibre style.
 */
export function MapViewGoogle({
  routes = [],
  activeIndex = 0,
  onSelectRoute,
  origin,
  destination,
  onMapClick,
  onPinMove,
  stations,
  field,
  showAirField = true,
  compact = false,
  desktopPanelWidth = 0,
  bottomInset = 0,
  onError,
}: Props) {
  const holder = useRef<HTMLDivElement>(null);
  const mapRef = useRef<GMap>(null);
  const layerRef = useRef<{
    air: GMap | null;
    routes: GMap[];
    stations: GMap[];
    info: GMap | null;
    origin: GMap | null;
    destination: GMap | null;
  }>({ air: null, routes: [], stations: [], info: null, origin: null, destination: null });
  const [ready, setReady] = useState(false);
  const { resolved } = useTheme();

  // Create the map once the API script is available.
  useEffect(() => {
    let cancelled = false;
    if (!KEY) {
      onError?.();
      return;
    }
    loadGoogleMaps(KEY)
      .then(() => {
        if (cancelled || !holder.current || mapRef.current) return;
        const google = (window as unknown as { google: GMap }).google;
        if (typeof google?.maps?.Map !== 'function') throw new Error('Google Maps API loaded without the Map constructor');
        const BENGALURU_BOUNDS = {
          north: 13.16 + BOUNDS_BUFFER,
          south: 12.78 - BOUNDS_BUFFER,
          east: 77.78 + BOUNDS_BUFFER,
          west: 77.4 - BOUNDS_BUFFER,
        };
        const map = new google.maps.Map(holder.current, {
          center: SERVICE_CENTER,
          zoom: 12,
          // Soft restriction: the map snaps back to the buffered city rather than
          // refusing to move at the service edge.
          restriction: { latLngBounds: BENGALURU_BOUNDS, strictBounds: false },
          disableDefaultUI: true,
          zoomControl: true,
          fullscreenControl: false,
          mapTypeControl: false,
          streetViewControl: false,
          clickableIcons: false,
          gestureHandling: 'greedy',
          styles: resolved === 'dark' ? DARK_STYLE : LIGHT_STYLE,
        });
        map.addListener('click', (event: GMap) => {
          if (event.latLng) onMapClick?.(event.latLng.lat(), event.latLng.lng());
        });

        // --- Fallback detection for quota/auth/tile failures ---
        // The Maps JS API does NOT throw when tiles fail to load (quota
        // exhausted, referer not allowed, API not activated, over quota).
        // It only throws on script-load failure. So we must detect these
        // runtime failures explicitly:
        //  1) google.maps.event 'auth_failure' on the map (and the global
        //     window.gm_authFailure hook Google calls for auth errors).
        //  2) A tilesloaded watchdog: if tiles never load within 3.5s, treat
        //     it as a failure and fall back.
        let failed = false;
        const triggerFallback = (reason: string) => {
          if (failed || cancelled) return;
          failed = true;
          console.error('Google map unavailable, falling back to MapLibre:', reason);
          if (!cancelled) onError?.();
        };

        // Global auth-failure hook (Google calls this for key/auth errors).
        (window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
          triggerFallback('gm_authFailure callback');
        };
        // Map-level auth failure event (if supported by this API version).
        try {
          google.maps.event.addListener(map, 'auth_failure', () => {
            triggerFallback('map auth_failure event');
          });
        } catch {
          /* event may not be supported; global hook + watchdog still cover us */
        }

        // tilesloaded watchdog. A background tab never receives tiles, so hidden
        // time is retried instead of counted as a failure; only a visible map that
        // still has no tiles after ~8 s (quota/auth/tile) falls back.
        let watchdog: number | undefined;
        let attempts = 0;
        const checkTiles = () => {
          if (failed || cancelled) return;
          if (document.visibilityState === 'hidden' && attempts < 6) {
            attempts += 1;
            watchdog = window.setTimeout(checkTiles, 5000);
            return;
          }
          triggerFallback('tilesloaded did not fire within 8s (quota/auth/tile failure)');
        };
        watchdog = window.setTimeout(checkTiles, 8000);
        google.maps.event.addListenerOnce(map, 'tilesloaded', () => {
          if (watchdog !== undefined) window.clearTimeout(watchdog);
        });

        mapRef.current = map;
        setReady(true);
      })
      .catch((error: unknown) => {
        console.error('Google map unavailable, falling back to MapLibre', error);
        if (!cancelled) onError?.();
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Theme swap.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setOptions({ styles: resolved === 'dark' ? DARK_STYLE : LIGHT_STYLE });
  }, [resolved, ready]);

  // Air field as a ground overlay.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const layer = layerRef.current;
    if (layer.air) {
      layer.air.setMap(null);
      layer.air = null;
    }
    if (!showAirField || !field) return;
    const url = fieldImage(field);
    if (!url) return;
    const [minLon, minLat, maxLon, maxLat] = field.bbox;
    const google = (window as unknown as { google: GMap }).google;
    layer.air = new google.maps.GroundOverlay(url, {
      north: maxLat,
      south: minLat,
      east: maxLon,
      west: minLon,
    });
    layer.air.setMap(map);
    layer.air.setOpacity?.(airOpacity(map.getZoom?.() ?? 12));
  }, [field, showAirField, ready]);

  // Hide the air field overlay when zoomed in.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const google = (window as unknown as { google: GMap }).google;
    const apply = () => {
      const layer = layerRef.current;
      if (!layer.air) return;
      const zoom = map.getZoom?.() ?? 12;
      const opacity = airOpacity(zoom);
      layer.air.setOpacity?.(opacity);
      layer.air.setMap(opacity > 0 ? map : null);
    };
    apply();
    const listener = google.maps.event.addListener(map, 'zoom_changed', apply);
    return () => google.maps.event.removeListener(listener);
  }, [ready]);

  // Station gauges.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const google = (window as unknown as { google: GMap }).google;
    const layer = layerRef.current;
    for (const marker of layer.stations) marker.setMap(null);
    layer.stations = [];
    layer.info?.close();

    for (const feature of stations?.features ?? []) {
      const { value, band, observedAt, name, source } = feature.properties as unknown as {
        value: number;
        band: string | null;
        observedAt: string;
        name: string;
        source: string;
      };
      const [lon, lat] = feature.geometry.coordinates as [number, number];
      const colour = bandColor(band ?? '');
      const icon = {
        url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><circle cx="22" cy="22" r="19" fill="#ffffff" stroke="${colour}" stroke-width="4"/><text x="22" y="27" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#1f2b24">${Math.round(value)}</text></svg>`,
        )}`,
        scaledSize: new google.maps.Size(26, 26),
        anchor: new google.maps.Point(13, 13),
      };
      const marker = new google.maps.Marker({ position: { lat, lng: lon }, map, icon, title: name });
      const info = new google.maps.InfoWindow({
        content: `<div style="font-family:system-ui,sans-serif;max-width:190px;padding:2px 4px">
          <strong style="font-size:12px">${name}</strong>
          <div style="font-size:20px;margin-top:2px">${Math.round(value * 10) / 10}<span style="font-size:11px;color:#5c6a61"> µg/m³ PM2.5</span></div>
          <div style="font-size:11px;color:#5c6a61">${band ?? 'Estimated'} · ${source.toUpperCase()} · ${relativeTime(observedAt)}</div>
        </div>`,
      });
      marker.addListener('click', () => {
        layer.info?.close();
        info.open({ map, anchor: marker });
        layer.info = info;
      });
      layer.stations.push(marker);
    }
  }, [stations, ready]);

  // Route polylines plus camera fit.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const google = (window as unknown as { google: GMap }).google;
    const layer = layerRef.current;
    for (const line of layer.routes) line.setMap(null);
    layer.routes = [];
    if (routes.length === 0) return;

    const bounds = new google.maps.LatLngBounds();
    routes.forEach((route, index) => {
      const selected = index === activeIndex;
      const weight = selected ? 6 : 4;
      const opacity = selected ? 0.95 : 0.55;
      route.legs.forEach((leg, legIndex) => {
        // Numbered inside this route only, so the selected route's 1..n never
        // inherits the other routes' leg counts.
        const thisStep = legIndex + 1;
        // The badge follows the leg's mode, never a separate palette, so a numbered
        // step cannot read as a different mode than the line beneath it.
        const stepColor = MODE_COLOR[leg.mode] ?? STEP_COLORS[0]!;
        const path = leg.geometry.coordinates.map(([lon, lat]) => ({ lat, lng: lon }));
        const isWalk = leg.mode === 'walk';
        // A white casing under a dashed walk line would show through the gaps and make
        // the segment read as white; walking goes without one and keeps its own colour.
        const casing = isWalk
          ? null
          : new google.maps.Polyline({
              path,
              map,
              strokeColor: '#ffffff',
              strokeOpacity: selected ? 0.9 : 0.5,
              strokeWeight: weight + 2.5,
              zIndex: selected ? 20 : 10,
              clickable: false,
            });
        // Walking is drawn as a dashed line so the segment is identifiable without
        // relying on colour, and stays visible at inactive opacity.
        const line = new google.maps.Polyline({
          path,
          map,
          strokeColor: MODE_COLOR[leg.mode] ?? '#2f7d5b',
          strokeOpacity: isWalk ? 0 : opacity,
          strokeWeight: weight,
          zIndex: selected ? 21 : 11,
          ...(isWalk
            ? {
                icons: [
                  {
                    icon: {
                      path: 'M 0,-1 0,1',
                      strokeColor: MODE_COLOR.walk,
                      strokeOpacity: selected ? 1 : 0.85,
                      strokeWeight: weight,
                      scale: 4,
                    },
                    offset: '0',
                    repeat: '11px',
                  },
                ],
              }
            : {}),
        });
        if (onSelectRoute) {
          const select = () => onSelectRoute(index);
          line.addListener('click', select);
          casing?.addListener('click', select);
        }
        if (casing) layer.routes.push(casing);
        layer.routes.push(line);
        const mid = path[Math.floor(path.length / 2)] ?? path[0];
        // Only the selected route's numbered steps appear on the map.
        if (mid && selected && route.legs.length > 1) {
          const numMarker = new google.maps.Marker({
            position: mid,
            map,
            icon: {
              url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(
                `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22"><circle cx="11" cy="11" r="10" fill="#ffffff" stroke="${stepColor}" stroke-width="2.4"/><text x="11" y="15" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11" font-weight="700" fill="${stepColor}">${thisStep}</text></svg>`,
              )}`,
              scaledSize: new google.maps.Size(22, 22),
              anchor: new google.maps.Point(11, 11),
            },
            zIndex: selected ? 120 : 20,
          });
          layer.routes.push(numMarker);
        }
        for (const point of path) bounds.extend(point);
      });
    });

    const padding = compact
      ? { top: 60, right: 24, bottom: Math.max(140, bottomInset + 40), left: 24 }
      : { top: 48, right: 48, bottom: 96, left: desktopPanelWidth + 24 };
    map.fitBounds(bounds, { padding });
  }, [routes, activeIndex, ready, compact, bottomInset, desktopPanelWidth, onSelectRoute]);

  // Origin and destination pins.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const google = (window as unknown as { google: GMap }).google;
    const layer = layerRef.current;
    layer.origin?.setMap(null);
    layer.destination?.setMap(null);
    layer.origin = null;
    layer.destination = null;

    if (origin) {
      layer.origin = new google.maps.Marker({
        position: { lat: origin.lat, lng: origin.lon },
        map,
        icon: {
          url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(pinSvg('origin'))}`,
          scaledSize: new google.maps.Size(22, 22),
          anchor: new google.maps.Point(11, 11),
        },
        title: origin.label,
        draggable: Boolean(onPinMove),
      });
      layer.origin.addListener('dragend', (event: GMap) =>
        onPinMove?.('origin', event.latLng.lat(), event.latLng.lng()),
      );
    }
    if (destination) {
      layer.destination = new google.maps.Marker({
        position: { lat: destination.lat, lng: destination.lon },
        map,
        icon: {
          url: `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(pinSvg('destination'))}`,
          scaledSize: new google.maps.Size(26, 34),
          anchor: new google.maps.Point(13, 34),
        },
        title: destination.label,
        draggable: Boolean(onPinMove),
      });
      layer.destination.addListener('dragend', (event: GMap) =>
        onPinMove?.('destination', event.latLng.lat(), event.latLng.lng()),
      );
    }
  }, [origin, destination, ready, onPinMove]);

  return (
    <div
      ref={holder}
      className="absolute inset-0 h-full w-full"
      role="application"
      aria-label="Map of Bengaluru with estimated air quality and routes"
      data-map-provider="google"
    />
  );
}
