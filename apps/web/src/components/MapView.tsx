import { useEffect, useRef, useState } from 'react';
import type { Feature } from 'geojson';
import maplibregl, { type Map as MapLibreMap, LngLatBounds } from 'maplibre-gl';
import { cellToBoundary } from 'h3-js';
import type { AirField, Route, StationFeatureCollection } from '@zephyr/shared';
import type { Place } from '../lib/store';
import { useTheme } from '../lib/theme';
import { bandColor, concentration, relativeTime } from '../lib/format';

const LIGHT_STYLE =
  (import.meta.env.VITE_MAP_STYLE_LIGHT as string | undefined) ?? '/map/zephyr-light.json';
const DARK_STYLE =
  (import.meta.env.VITE_MAP_STYLE_DARK as string | undefined) ?? '/map/zephyr-dark.json';

/** Service bbox from model.config.json, used only as the initial view. */
const SERVICE_BOUNDS: [number, number, number, number] = [77.4, 12.78, 77.78, 13.16];

/**
 * Panning allowance beyond the service bbox (~7 km). The city stays the focus, but
 * edge trips, the outskirts and a little overscroll must not feel clipped.
 */
const BOUNDS_BUFFER = 0.07;
const PAN_BOUNDS: [[number, number], [number, number]] = [
  [SERVICE_BOUNDS[0] - BOUNDS_BUFFER, SERVICE_BOUNDS[1] - BOUNDS_BUFFER],
  [SERVICE_BOUNDS[2] + BOUNDS_BUFFER, SERVICE_BOUNDS[3] + BOUNDS_BUFFER],
];


export interface HotspotCell {
  cell: string;
  area?: string | null;
  lat: number;
  lon: number;
  band: string;
  journeys: number;
  avgPm25: number;
  burden: number;
  modes?: Array<{ mode: string; count: number }>;
  topRoadClasses?: string[];
}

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
  colorByAir?: boolean;
  hotspots?: HotspotCell[];
  onHotspotClick?: (cell: HotspotCell) => void;
  compact?: boolean;
  desktopPanelWidth?: number;
  bottomInset?: number;
}

/** Mode colour from the theme tokens; module-level so route features can use it. */
function modeColor(mode: string): string {
  return mode === 'bus'
    ? cssVar('--mode-bus', '#1D6FD1')
    : mode === 'metro'
      ? cssVar('--mode-metro', '#8A44B0')
      : mode === 'car'
        ? cssVar('--mode-car', '#B8740A')
        : cssVar('--mode-walk', '#6F7F76');
}

function cssVar(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/**
 * MapLibre flattens feature properties, so a polygon's `modes` array arrives as a
 * JSON string and `modes.map` throws. Always prefer the real cell object from the
 * hotspots prop, and fall back to a normalised copy of the property bag.
 */
function cellFromFeature(raw: unknown, cells: HotspotCell[]): HotspotCell {
  const properties = (raw ?? {}) as Record<string, unknown>;
  const id = String(properties.cell ?? '');
  const match = cells.find((cell) => cell.cell === id);
  if (match) return match;
  const modes = typeof properties.modes === 'string' ? safeParseArray(properties.modes) : properties.modes;
  return {
    ...(properties as unknown as HotspotCell),
    cell: id,
    area: typeof properties.area === 'string' ? properties.area : null,
    lat: Number(properties.lat),
    lon: Number(properties.lon),
    avgPm25: Number(properties.avgPm25),
    burden: Number(properties.burden),
    journeys: Number(properties.journeys),
    band: String(properties.band ?? ''),
    modes: Array.isArray(modes) ? (modes as HotspotCell['modes']) : [],
  };
}

function safeParseArray(value: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function rampColor(pm25: number): string {
  if (pm25 <= 30) return 'var(--ramp-1)';
  if (pm25 <= 60) return 'var(--ramp-2)';
  if (pm25 <= 90) return 'var(--ramp-3)';
  if (pm25 <= 120) return 'var(--ramp-4)';
  if (pm25 <= 250) return 'var(--ramp-5)';
  return 'var(--ramp-6)';
}

const ROUTE_LAYERS = ['route-line', 'route-dashed'];

/** Bilinear upsample + light blur, so the field reads as air, not as cells. */
export function fieldImage(field: AirField): string | null {
  const small = document.createElement('canvas');
  small.width = field.width;
  small.height = field.height;
  const smallCtx = small.getContext('2d');
  if (!smallCtx) return null;

  const colors = [1, 2, 3, 4, 5, 6].map((index) => cssVar(`--ramp-${index}`, '#86bf68'));
  const rgb = colors.map((hex) => {
    const value = hex.replace('#', '');
    return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
  });

  const source = smallCtx.createImageData(field.width, field.height);
  for (let i = 0; i < field.pm25.length; i += 1) {
    const pm = field.pm25[i] ?? 0;
    const bucket = pm <= 30 ? 0 : pm <= 60 ? 1 : pm <= 90 ? 2 : pm <= 120 ? 3 : pm <= 250 ? 4 : 5;
    const [r, g, b] = rgb[bucket]!;
    source.data[i * 4] = r;
    source.data[i * 4 + 1] = g;
    source.data[i * 4 + 2] = b;
    source.data[i * 4 + 3] = 255;
  }
  smallCtx.putImageData(source, 0, 0);

  const smooth = document.createElement('canvas');
  smooth.width = field.width * 6;
  smooth.height = field.height * 6;
  const smoothCtx = smooth.getContext('2d');
  if (!smoothCtx) return null;
  smoothCtx.imageSmoothingEnabled = true;
  smoothCtx.imageSmoothingQuality = 'high';
  smoothCtx.drawImage(small, 0, 0, smooth.width, smooth.height);

  const blurred = document.createElement('canvas');
  blurred.width = smooth.width;
  blurred.height = smooth.height;
  const blurredCtx = blurred.getContext('2d');
  if (!blurredCtx) return null;
  blurredCtx.filter = 'blur(5px)';
  blurredCtx.drawImage(smooth, 0, 0);
  blurredCtx.filter = 'none';

  // Feather the four edges so the field dissolves into the basemap instead of
  // ending on a hard rectangle, then keep the whole wash quiet.
  blurredCtx.globalCompositeOperation = 'destination-in';
  const fade = Math.min(blurred.width, blurred.height) * 0.16;
  for (const [x0, y0, x1, y1] of [
    [0, 0, fade, 0],
    [blurred.width, 0, blurred.width - fade, 0],
    [0, 0, 0, fade],
    [0, blurred.height, 0, blurred.height - fade],
  ] as const) {
    const gradient = blurredCtx.createLinearGradient(x0, y0, x1, y1);
    gradient.addColorStop(0, 'rgba(0,0,0,0)');
    gradient.addColorStop(1, 'rgba(0,0,0,1)');
    blurredCtx.fillStyle = gradient;
    blurredCtx.fillRect(0, 0, blurred.width, blurred.height);
  }
  return blurred.toDataURL('image/png');
}

export function MapView({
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
  colorByAir = false,
  hotspots,
  onHotspotClick,
  compact = false,
  desktopPanelWidth = 424,
  bottomInset = 0,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [ready, setReady] = useState(0);
  const { resolved } = useTheme();
  const originMarker = useRef<maplibregl.Marker | null>(null);
  const destinationMarker = useRef<maplibregl.Marker | null>(null);
  const stationMarkers = useRef<maplibregl.Marker[]>([]);
  const fitted = useRef(false);
  // The map and its input handlers are created once, so they read the current
  // hotspots and callbacks from a ref instead of the first render's closure.
  const interactive = useRef({
    hotspots: hotspots ?? [],
    onHotspotClick,
    onSelectRoute,
    onMapClick,
  });

  useEffect(() => {
    interactive.current = { hotspots: hotspots ?? [], onHotspotClick, onSelectRoute, onMapClick };
  }, [hotspots, onHotspotClick, onSelectRoute, onMapClick]);

  const padding = () =>
    compact
      ? { top: 72, bottom: 300 + bottomInset, left: 24, right: 24 }
      : { top: 88, bottom: 96, left: desktopPanelWidth, right: 96 };

  // Create the map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: resolved === 'dark' ? DARK_STYLE : LIGHT_STYLE,
      center: [77.5946, 12.9716],
      zoom: 11.2,
      minZoom: 9,
      maxZoom: 18.5,
      maxPitch: 55,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      maxBounds: PAN_BOUNDS,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    map.addControl(
      new maplibregl.GeolocateControl({
        positionOptions: { enableHighAccuracy: false },
        trackUserLocation: false,
        showAccuracyCircle: false,
      }),
      'bottom-right',
    );

    map.on('load', () => {
      if (!fitted.current) {
        fitted.current = true;
        map.fitBounds(
          [
            [SERVICE_BOUNDS[0], SERVICE_BOUNDS[1]],
            [SERVICE_BOUNDS[2], SERVICE_BOUNDS[3]],
          ],
          { padding: padding(), duration: 0 },
        );
      }
      setReady((value) => value + 1);
    });
    map.on('style.load', () => setReady((value) => value + 1));
    mapRef.current = map;

    const clickHandler = (event: maplibregl.MapMouseEvent) => {
      const layers = [...ROUTE_LAYERS, 'hotspot-fill'].filter((layer) => map.getLayer(layer));
      const features = layers.length > 0 ? map.queryRenderedFeatures(event.point, { layers }) : [];
      const hotspot = features.find((feature) => feature.layer.id === 'hotspot-fill');
      const current = interactive.current;
      if (hotspot && current.onHotspotClick) {
        current.onHotspotClick(cellFromFeature(hotspot.properties, current.hotspots));
        return;
      }
      const routeFeature = features.find((feature) => feature.properties?.routeIndex !== undefined);
      if (routeFeature && onSelectRoute) {
        onSelectRoute(Number(routeFeature.properties.routeIndex));
        return;
      }
      onMapClick?.(event.lngLat.lat, event.lngLat.lng);
    };
    map.on('click', clickHandler);

    // Hovering a hotspot hexagon names the area straight away, before any click.
    const tooltip = new maplibregl.Popup({
      className: 'hotspot-tip',
      closeButton: false,
      closeOnClick: false,
      offset: 12,
      maxWidth: '240px',
    });
    let hoveredCell = '';

    const pointer = (event: maplibregl.MapMouseEvent) => {
      const routeLayers = ROUTE_LAYERS.filter((layer) => map.getLayer(layer));
      const routeFeatures = routeLayers.length > 0 ? map.queryRenderedFeatures(event.point, { layers: routeLayers }) : [];
      const hotspotFeatures = map.getLayer('hotspot-fill')
        ? map.queryRenderedFeatures(event.point, { layers: ['hotspot-fill'] })
        : [];
      const onHotspot = hotspotFeatures.length > 0;
      map.getCanvas().style.cursor = onHotspot || routeFeatures.length > 0 ? 'pointer' : '';

      if (!onHotspot) {
        if (hoveredCell) {
          hoveredCell = '';
          tooltip.remove();
        }
        return;
      }

      const cell = cellFromFeature(hotspotFeatures[0]!.properties, interactive.current.hotspots);
      if (hoveredCell === cell.cell) {
        tooltip.setLngLat(event.lngLat);
        return;
      }
      hoveredCell = cell.cell;

      const node = document.createElement('div');
      node.style.cssText = 'font-family:inherit;max-width:220px;padding:1px 2px;';
      const name = document.createElement('p');
      name.style.cssText = 'margin:0;font-weight:600;font-size:12px;';
      name.textContent = cell.area ?? 'Unnamed area';
      const reading = document.createElement('p');
      reading.style.cssText = 'margin:2px 0 0;font-size:12px;';
      reading.textContent = `${concentration(cell.avgPm25)} · ${cell.band}`;
      const demand = document.createElement('p');
      demand.style.cssText = 'margin:2px 0 0;font-size:11px;color:var(--text-muted);';
      demand.textContent = `${cell.journeys} journeys through this area`;
      node.append(name, reading, demand);
      tooltip.setLngLat(event.lngLat).setDOMContent(node).addTo(map);
    };
    map.on('mousemove', pointer);

    return () => {
      tooltip.remove();
      map.off('click', clickHandler);
      map.off('mousemove', pointer);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Theme switch swaps the whole style; data is re-installed on style.load.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !fitted.current) return;
    map.setStyle(resolved === 'dark' ? DARK_STYLE : LIGHT_STYLE);
  }, [resolved]);

  // Route geometry, casings, chevrons, duration pills and boarding badges.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || ready === 0) return;

    const lineFeatures: Feature[] = [];
    const labelFeatures: Feature[] = [];
    const badgeFeatures: Feature[] = [];
    const stepFeatures: Feature[] = [];

    routes.forEach((route, index) => {
      const selected = index === activeIndex;
      route.legs.forEach((leg, legIndex) => {
        // Numbered within this route, never across routes: leg 1 of the cleanest route
        // reads "1" even when the fastest route has eight legs in total.
        const thisStep = legIndex + 1;
        lineFeatures.push({
          type: 'Feature',
          properties: {
            routeIndex: index,
            mode: leg.mode,
            active: index === activeIndex,
            pm25: leg.avgPm25,
            duration: `${Math.round(leg.minutes)} min`,
          },
          geometry: leg.geometry,
        });

        const coords = leg.geometry.coordinates;
        const middle = coords[Math.floor(coords.length / 2)];
        if (middle) {
          labelFeatures.push({
            type: 'Feature',
            properties: {
              routeIndex: index,
              active: index === activeIndex,
              label: `${Math.round(leg.minutes)} min`,
            },
            geometry: { type: 'Point', coordinates: middle },
          });
        }

        // Only the selected route's steps are drawn, so two routes never share the map.
        if (coords.length > 1 && route.legs.length > 1 && selected) {
          // Badge colour follows the leg's mode, so a numbered step never reads as a
          // different mode than the line under it; the number still separates steps.
          stepFeatures.push({
            type: 'Feature',
            properties: {
              routeIndex: index,
              active: index === activeIndex,
              label: String(thisStep),
              color: modeColor(leg.mode),
            },
            geometry: { type: 'Point', coordinates: coords[Math.floor(coords.length / 2)]! },
          });
        }
        if ((leg.mode === 'bus' || leg.mode === 'metro') && coords.length > 1 && selected) {
          badgeFeatures.push({
            type: 'Feature',
            properties: {
              routeIndex: index,
              active: index === activeIndex,
              label: 'B',
              stopName: leg.from,
              kind: 'board',
            },
            geometry: { type: 'Point', coordinates: coords[0]! },
          });
          badgeFeatures.push({
            type: 'Feature',
            properties: {
              routeIndex: index,
              active: index === activeIndex,
              label: 'A',
              stopName: leg.to,
              kind: 'alight',
            },
            geometry: { type: 'Point', coordinates: coords[coords.length - 1]! },
          });
        }
      });
    });

    const data = {
      type: 'FeatureCollection' as const,
      features: lineFeatures,
    };

    if (map.getSource('routes')) {
      (map.getSource('routes') as maplibregl.GeoJSONSource).setData(data);
    } else {
      map.addSource('routes', { type: 'geojson', data });
      const surface = cssVar('--surface', '#ffffff');
      map.addLayer({
        id: 'route-casing',
        type: 'line',
        source: 'routes',
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': surface,
          'line-width': ['case', ['==', ['get', 'active'], true], 9, 7],
          'line-opacity': 0.9,
        },
      });
    }

    const colorExpression = colorByAir
      ? [
          'interpolate',
          ['linear'],
          ['get', 'pm25'],
          20,
          cssVar('--ramp-1', '#2E9E7B'),
          60,
          cssVar('--ramp-2', '#86BF68'),
          90,
          cssVar('--ramp-3', '#E2CA4C'),
          130,
          cssVar('--ramp-4', '#E8943A'),
          220,
          cssVar('--ramp-5', '#D2553B'),
          320,
          cssVar('--ramp-6', '#8E2C3F'),
        ]
      : [
          'match',
          ['get', 'mode'],
          'bus',
          modeColor('bus'),
          'metro',
          modeColor('metro'),
          'car',
          modeColor('car'),
          modeColor('walk'),
        ];

    const widthExpr = ['case', ['==', ['get', 'active'], true], 6, 4];
    const opacityExpr = ['case', ['==', ['get', 'active'], true], 1, 0.55];

    if (map.getLayer('route-line')) {
      map.setPaintProperty('route-line', 'line-color', colorExpression as unknown as string);
      map.setPaintProperty('route-dashed', 'line-color', colorExpression as unknown as string);
    } else {
      map.addLayer({
        id: 'route-line',
        type: 'line',
        source: 'routes',
        filter: ['!=', ['get', 'mode'], 'walk'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': colorExpression as unknown as string,
          'line-width': widthExpr as unknown as number,
          'line-opacity': opacityExpr as unknown as number,
        },
      });
      map.addLayer({
        id: 'route-dashed',
        type: 'line',
        source: 'routes',
        filter: ['==', ['get', 'mode'], 'walk'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': colorExpression as unknown as string,
          // Walking is a wide, tightly dashed line: the dash is what marks it as a
          // walk, so it must survive at inactive opacity as well as by colour.
          'line-width': ['case', ['==', ['get', 'active'], true], 5, 4] as unknown as number,
          'line-dasharray': [1.1, 1.3],
          'line-opacity': ['case', ['==', ['get', 'active'], true], 1, 0.85] as unknown as number,
        },
      });
    }

    if (map.getSource('route-labels')) {
      (map.getSource('route-labels') as maplibregl.GeoJSONSource).setData({
        type: 'FeatureCollection',
        features: labelFeatures,
      });
      (map.getSource('route-badges') as maplibregl.GeoJSONSource).setData({
        type: 'FeatureCollection',
        features: badgeFeatures,
      });
      const stepSource = map.getSource('route-steps') as maplibregl.GeoJSONSource | undefined;
      if (stepSource) stepSource.setData({ type: 'FeatureCollection', features: stepFeatures });
    } else {
      map.addSource('route-labels', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: labelFeatures },
      });
      map.addLayer({
        id: 'route-duration',
        type: 'symbol',
        source: 'route-labels',
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 10.5,
          'text-font': ['Noto Sans Regular'],
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': cssVar('--text', '#18211d'),
          'text-halo-color': cssVar('--surface', '#ffffff'),
          'text-halo-width': 2,
          'text-opacity': ['case', ['==', ['get', 'active'], true], 1, 0.7] as unknown as number,
        },
      });
      map.addSource('route-badges', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: badgeFeatures },
      });
      map.addSource('route-steps', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: stepFeatures },
      });
      map.addLayer({
        id: 'route-badge-circles',
        type: 'circle',
        source: 'route-badges',
        paint: {
          'circle-radius': 8,
          'circle-color': [
            'case',
            ['==', ['get', 'kind'], 'board'],
            cssVar('--primary', '#1f6f5c'),
            cssVar('--accent', '#a84e2a'),
          ] as unknown as string,
          'circle-stroke-color': cssVar('--surface', '#ffffff'),
          'circle-stroke-width': 1.5,
        },
      });
      map.addLayer({
        id: 'route-badge-text',
        type: 'symbol',
        source: 'route-badges',
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 9,
          'text-font': ['Noto Sans Regular'],
        },
        paint: { 'text-color': '#ffffff' },
      });
      map.addLayer({
        id: 'route-step-circles',
        type: 'circle',
        source: 'route-steps',
        paint: {
          'circle-radius': 9,
          'circle-color': cssVar('--surface', '#ffffff'),
          'circle-stroke-color': ['get', 'color'] as unknown as string,
          'circle-stroke-width': 2.5,
        },
      });
      map.addLayer({
        id: 'route-step-text',
        type: 'symbol',
        source: 'route-steps',
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 10,
          'text-font': ['Noto Sans Regular'],
        },
        paint: { 'text-color': ['get', 'color'] as unknown as string },
      });
    }

    // Direction chevrons, one per leg line.
    if (!map.getLayer('route-chevrons')) {
      map.addLayer({
        id: 'route-chevrons',
        type: 'symbol',
        source: 'routes',
        layout: {
          'symbol-placement': 'line',
          'symbol-spacing': 90,
          'text-field': '›',
          'text-size': 15,
          'text-font': ['Noto Sans Regular'],
          'text-rotation-alignment': 'map',
          'text-keep-upright': false,
        },
        paint: {
          'text-color': cssVar('--surface', '#ffffff'),
          'text-halo-color': cssVar('--surface', '#ffffff'),
          'text-halo-width': 0.4,
          'text-opacity': 0.85,
        },
      });
    }

    // Simple draw-in: grow the line width over ~600ms.
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced || widthExpr === undefined) {
      map.setPaintProperty('route-line', 'line-width', widthExpr as unknown as number);
    } else {
      const start = performance.now();
      const animate = (now: number) => {
        const t = Math.min(1, (now - start) / 600);
        const factor = 0.25 + 0.75 * (1 - (1 - t) ** 3);
        try {
          map.setPaintProperty('route-line', 'line-width', ['*', factor, widthExpr] as unknown as number);
          map.setPaintProperty(
            'route-dashed',
            'line-width',
            ['*', factor, ['case', ['==', ['get', 'active'], true], 5, 4]] as unknown as number,
          );
        } catch {
          /* style swapped mid-animation */
        }
        if (t < 1) requestAnimationFrame(animate);
      };
      requestAnimationFrame(animate);
    }

    // Fit to the selected route.
    const active = routes[activeIndex];
    const coords = active?.legs.flatMap((leg) => leg.geometry.coordinates) ?? [];
    if (coords.length > 1) {
      const bounds = new LngLatBounds();
      for (const [lon, lat] of coords) bounds.extend([lon, lat]);
      map.fitBounds(bounds, { padding: padding(), duration: 700, maxZoom: 16 });
    }
  }, [routes, activeIndex, ready, colorByAir, compact, bottomInset, desktopPanelWidth]);

  // Air field overlay.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || ready === 0) return;
    if (!showAirField || !field) {
      if (map.getLayer('air-field')) map.removeLayer('air-field');
      if (map.getSource('air-field')) map.removeSource('air-field');
      return;
    }
    const url = fieldImage(field);
    if (!url) return;
    const [minLon, minLat, maxLon, maxLat] = field.bbox;
    const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [
      [minLon, maxLat],
      [maxLon, maxLat],
      [maxLon, minLat],
      [minLon, minLat],
    ];
    if (map.getSource('air-field')) {
      (map.getSource('air-field') as maplibregl.ImageSource).updateImage({ url, coordinates });
    } else {
      map.addSource('air-field', { type: 'image', url, coordinates });
      map.addLayer(
        {
          id: 'air-field',
          type: 'raster',
          source: 'air-field',
          // Read as air when far out, fade away as the streets take over. No hard
          // cutoff at a zoom the default view happens to sit on.
          paint: {
            'raster-opacity': [
              'interpolate',
              ['linear'],
              ['zoom'],
              9,
              0.5,
              11.5,
              0.44,
              13,
              0.3,
              14.2,
              0,
            ] as unknown as number,
            'raster-fade-duration': 300,
            'raster-resampling': 'linear',
          },
        },
        map.getLayer('road-motorway-casing') ? 'road-motorway-casing' : undefined,
      );
    }
  }, [showAirField, field, ready, resolved]);

  // Hotspot cells (admin).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || ready === 0) return;
    if (!hotspots || hotspots.length === 0) {
      if (map.getLayer('hotspot-fill')) map.removeLayer('hotspot-fill');
      if (map.getLayer('hotspot-outline')) map.removeLayer('hotspot-outline');
      if (map.getSource('hotspots')) map.removeSource('hotspots');
      return;
    }
    const features = hotspots.map((cell) => {
      const boundary = cellToBoundary(cell.cell);
      const ring = boundary.map(([lat, lon]) => [lon, lat]);
      ring.push(ring[0]!);
      return {
        type: 'Feature' as const,
        properties: { ...cell },
        geometry: { type: 'Polygon' as const, coordinates: [ring] },
      };
    });
    const data = { type: 'FeatureCollection' as const, features };
    if (map.getSource('hotspots')) {
      (map.getSource('hotspots') as maplibregl.GeoJSONSource).setData(data);
    } else {
      map.addSource('hotspots', { type: 'geojson', data });
      map.addLayer({
        id: 'hotspot-fill',
        type: 'fill',
        source: 'hotspots',
        maxzoom: 12,
        paint: {
          'fill-color': [
            'match',
            ['get', 'band'],
            'Good',
            cssVar('--ramp-1', '#2E9E7B'),
            'Satisfactory',
            cssVar('--ramp-2', '#86BF68'),
            'Moderate',
            cssVar('--ramp-3', '#E2CA4C'),
            'Poor',
            cssVar('--ramp-4', '#E8943A'),
            'Very Poor',
            cssVar('--ramp-5', '#D2553B'),
            cssVar('--ramp-6', '#8E2C3F'),
          ] as unknown as string,
          'fill-opacity': 0.45,
        },
      });
      map.addLayer({
        id: 'hotspot-outline',
        type: 'line',
        source: 'hotspots',
        paint: { 'line-color': cssVar('--border-strong', '#C4CEC3'), 'line-width': 0.6 },
      });
      const bounds = new LngLatBounds();
      for (const cell of hotspots) bounds.extend([cell.lon, cell.lat]);
      if (hotspots.length > 0) map.fitBounds(bounds, { padding: 60, duration: 600, maxZoom: 13 });
    }
  }, [hotspots, ready]);

  // Station gauges with a small reading card.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || ready === 0) return;
    for (const marker of stationMarkers.current) marker.remove();
    stationMarkers.current = [];

    for (const feature of stations?.features ?? []) {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'station-gauge';
      element.style.setProperty('--ring-color', rampColor(feature.properties.value));
      element.style.position = 'relative';
      element.textContent = String(Math.round(feature.properties.value));
      element.setAttribute(
        'aria-label',
        `${feature.properties.name}: ${concentration(feature.properties.value)}, ${feature.properties.band ?? 'estimated'}`,
      );
      element.title = `${feature.properties.name}: ${concentration(feature.properties.value)} (${feature.properties.source})`;

      const marker = new maplibregl.Marker({ element, anchor: 'center' })
        .setLngLat(feature.geometry.coordinates)
        .addTo(map);
      stationMarkers.current.push(marker);

      element.addEventListener('click', (event) => {
        event.stopPropagation();
        const popup = document.createElement('div');
        const title = document.createElement('p');
        title.style.cssText = 'font-weight:600;margin:0;font-size:12px;';
        title.textContent = feature.properties.name;
        const value = document.createElement('p');
        value.style.cssText = 'margin:2px 0 0;font-variant-numeric:tabular-nums;font-size:12px;';
        value.textContent = `${concentration(feature.properties.value)} · ${feature.properties.band ?? 'Estimated'}`;
        const meta = document.createElement('p');
        meta.style.cssText = 'margin:2px 0 0;color:var(--text-muted);font-size:11px;';
        meta.textContent = `${feature.properties.source} · ${relativeTime(feature.properties.observedAt)}`;
        popup.append(title, value, meta);
        new maplibregl.Popup({
          className: 'station-popup',
          closeButton: false,
          offset: 18,
          maxWidth: '220px',
        })
          .setLngLat(feature.geometry.coordinates)
          .setDOMContent(popup)
          .addTo(map);
      });
    }
    return () => {
      for (const marker of stationMarkers.current) marker.remove();
      stationMarkers.current = [];
    };
  }, [stations, ready, resolved]);

  // Origin and destination pins, draggable.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const makeOrigin = (place: Place) => {
      const element = document.createElement('div');
      element.className = 'map-pin-origin';
      element.setAttribute('aria-label', 'Origin');
      const marker = new maplibregl.Marker({ element, draggable: true })
        .setLngLat([place.lon, place.lat])
        .addTo(map);
      marker.on('dragend', () => {
        const position = marker.getLngLat();
        onPinMove?.('origin', position.lat, position.lng);
      });
      return marker;
    };

    const makeDestination = (place: Place) => {
      const element = document.createElement('div');
      element.className = 'map-pin-destination';
      element.innerHTML =
        '<svg width="22" height="30" viewBox="0 0 22 30" aria-hidden="true"><path d="M11 29c5-7 8-11.2 8-16A8 8 0 1 0 3 13c0 4.8 3 9 8 16Z" fill="currentColor" stroke="var(--surface)" stroke-width="2.4"/><path d="M7.5 9.5h7l-2.2 2.3 2.2 2.3h-7z" fill="var(--surface)"/></svg>';
      element.setAttribute('aria-label', 'Destination');
      const marker = new maplibregl.Marker({ element, draggable: true, anchor: 'bottom' })
        .setLngLat([place.lon, place.lat])
        .addTo(map);
      marker.on('dragend', () => {
        const position = marker.getLngLat();
        onPinMove?.('destination', position.lat, position.lng);
      });
      return marker;
    };

    originMarker.current?.remove();
    destinationMarker.current?.remove();
    originMarker.current = origin ? makeOrigin(origin) : null;
    destinationMarker.current = destination ? makeDestination(destination) : null;
  }, [origin, destination, onPinMove, ready]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 h-full w-full bg-sunken"
      role="application"
      aria-label="Map of Bengaluru with estimated air quality and routes"
    >
      <div className="sr-only">
        {routes[activeIndex]?.legs.map((leg, index) => (
          <p key={index}>
            {leg.mode} from {leg.from} to {leg.to}, {Math.round(leg.minutes)} minutes, estimated{' '}
            {concentration(leg.avgPm25)}
          </p>
        ))}
      </div>
      {hotspots && hotspots.length > 0 && (
        <div className="pointer-events-none absolute bottom-3 right-3 z-10 rounded-card border border-border bg-surface/95 px-2 py-1.5 text-[11px] text-muted">
          H3 cells · {hotspots[0]?.band ?? ''} to severe
        </div>
      )}
    </div>
  );
}

export { bandColor };
