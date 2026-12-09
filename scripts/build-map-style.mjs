/**
 * Generates the two Zephyr basemaps from the OpenMapTiles schema.
 * Run: node scripts/build-map-style.mjs
 * Output: apps/web/public/map/zephyr-light.json, zephyr-dark.json
 *
 * Land, water and parks are separated by small luminance steps, roads carry casings and
 * fade in by class, labels are title case with halos, POIs are hidden, aeroways are removed
 * (no runway artifact), buildings appear at z14 and extrude at z15.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SOURCE = { openmaptiles: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' } };
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
const SPRITE = 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm';

const FONT = ['Noto Sans Regular'];
const FONT_BOLD = ['Noto Sans Bold'];

const LIGHT = {
  name: 'Zephyr Light',
  land: '#f7f4ee',
  water: '#aed1de',
  waterLine: '#8fbccb',
  park: '#cfe6c8',
  wood: '#c0dcb6',
  grass: '#e2eeda',
  residential: '#f0ece3',
  industrial: '#ebe6d8',
  school: '#e6efe0',
  hospital: '#f4e6e3',
  pitch: '#d5e8cb',
  sand: '#eee5d2',
  roadCasing: '#cfc7b7',
  roadMinor: '#ffffff',
  roadSecondary: '#fbfdf9',
  roadPrimary: '#ffffff',
  motorway: '#fbf3e4',
  motorwayCasing: '#ddcdb2',
  rail: '#c2ccc0',
  boundary: '#b9c6ba',
  building: '#e8e2d6',
  buildingEdge: '#d7cfbe',
  building3d: '#eee8dc',
  label: '#1f2b24',
  labelMuted: '#586457',
  labelHalo: 'rgba(247,244,238,0.92)',
  roadLabel: '#5d6a62',
};

const DARK = {
  name: 'Zephyr Dark',
  land: '#0f1613',
  water: '#0d2028',
  waterLine: '#173540',
  park: '#13251a',
  wood: '#121d16',
  grass: '#14201a',
  residential: '#141c18',
  industrial: '#171d19',
  school: '#16211b',
  hospital: '#1d1a18',
  pitch: '#16221b',
  sand: '#1d1d18',
  roadCasing: '#1b2620',
  roadMinor: '#2b3731',
  roadSecondary: '#303d36',
  roadPrimary: '#39463e',
  motorway: '#3d4a40',
  motorwayCasing: '#202b24',
  rail: '#2c3a32',
  boundary: '#2f4037',
  building: '#1a2420',
  buildingEdge: '#22302a',
  building3d: '#1f2b25',
  label: '#e7eee9',
  labelMuted: '#9dab a2'.replace(' ', ''),
  labelHalo: 'rgba(14,20,18,0.85)',
  roadLabel: '#a9b7ae',
};

function roadLayers(p) {
  const layers = [];
  const roads = [
    {
      id: 'road-motorway',
      filter: ['==', ['get', 'class'], 'motorway'],
      casing: p.motorwayCasing,
      fill: p.motorway,
      width: [3, 4.5, 7, 12, 20],
      casingWidth: [4.5, 6.5, 10, 16, 26],
      minzoom: 5,
    },
    {
      id: 'road-trunk-primary',
      filter: ['in', ['get', 'class'], ['literal', ['trunk', 'primary']]],
      casing: p.roadCasing,
      fill: p.roadPrimary,
      width: [1.6, 2.4, 4, 8, 14],
      casingWidth: [3, 4, 6, 11, 19],
      minzoom: 7,
    },
    {
      id: 'road-secondary',
      filter: ['in', ['get', 'class'], ['literal', ['secondary', 'tertiary']]],
      casing: p.roadCasing,
      fill: p.roadSecondary,
      width: [1, 1.6, 2.6, 5, 9],
      casingWidth: [2, 2.8, 4.2, 7, 12],
      minzoom: 10,
    },
    {
      id: 'road-minor',
      filter: ['in', ['get', 'class'], ['literal', ['minor', 'street', 'street_limited']]],
      casing: p.roadCasing,
      fill: p.roadMinor,
      width: [0.8, 1.1, 1.8, 3.4, 6],
      casingWidth: [1.5, 2, 3, 5.4, 8],
      minzoom: 13,
    },
    {
      id: 'road-service',
      filter: ['in', ['get', 'class'], ['literal', ['service', 'track', 'path', 'pedestrian']]],
      casing: p.roadCasing,
      fill: p.roadMinor,
      width: [0.5, 0.8, 1.2, 2, 3],
      casingWidth: [1, 1.4, 2, 3, 4],
      minzoom: 15,
    },
  ];
  for (const road of roads) {
    layers.push({
      id: `${road.id}-casing`,
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: road.minzoom,
      filter: ['all', ['==', ['geometry-type'], 'LineString'], road.filter],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': road.casing,
        'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 5, road.casingWidth[0], 8, road.casingWidth[1], 12, road.casingWidth[2], 15, road.casingWidth[3], 18, road.casingWidth[4]],
      },
    });
    layers.push({
      id: road.id,
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: road.minzoom,
      filter: ['all', ['==', ['geometry-type'], 'LineString'], road.filter],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': road.fill,
        'line-width': ['interpolate', ['exponential', 1.4], ['zoom'], 5, road.width[0], 8, road.width[1], 12, road.width[2], 15, road.width[3], 18, road.width[4]],
        'line-opacity': road.id === 'road-minor' ? 0.95 : 1,
      },
    });
  }
  return layers;
}

function labelLayer(p, options) {
  const { id, sourceLayer, filter, size, minzoom, color, font = FONT, field = 'name:latin', letterSpacing } =
    options;
  return {
    id,
    type: 'symbol',
    source: 'openmaptiles',
    'source-layer': sourceLayer,
    minzoom,
    filter,
    layout: {
      'text-field': ['coalesce', ['get', field], ['get', 'name']],
      'text-font': font,
      'text-size': size,
      'text-transform': 'none',
      'text-letter-spacing': letterSpacing ?? 0.02,
      'text-padding': 4,
      'text-max-width': 8,
      ...(options.offset ? { 'text-offset': options.offset } : {}),
    },
    paint: {
      'text-color': color,
      'text-halo-color': p.labelHalo,
      'text-halo-width': options.halo ?? 1.4,
      'text-halo-blur': 0.4,
    },
  };
}

function build(p) {
  const layers = [
    { id: 'background', type: 'background', paint: { 'background-color': p.land } },
    {
      id: 'water',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'water',
      paint: { 'fill-color': p.water },
    },
    {
      id: 'waterway',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'waterway',
      minzoom: 9,
      paint: { 'line-color': p.waterLine, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 16, 3] },
    },
    {
      id: 'park',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'park',
      paint: { 'fill-color': p.park, 'fill-opacity': 0.9 },
    },
    {
      id: 'landcover-wood',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landcover',
      filter: ['==', ['get', 'class'], 'wood'],
      paint: { 'fill-color': p.wood, 'fill-opacity': 0.85 },
    },
    {
      id: 'landcover-grass',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landcover',
      filter: ['in', ['get', 'class'], ['literal', ['grass', 'scrub']]],
      paint: { 'fill-color': p.grass, 'fill-opacity': 0.7 },
    },
    {
      id: 'landuse-residential',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landuse',
      minzoom: 9,
      filter: ['==', ['get', 'class'], 'residential'],
      paint: { 'fill-color': p.residential, 'fill-opacity': 0.7 },
    },
    {
      id: 'landuse-industrial',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landuse',
      minzoom: 11,
      filter: ['in', ['get', 'class'], ['literal', ['industrial', 'commercial']]],
      paint: { 'fill-color': p.industrial, 'fill-opacity': 0.6 },
    },
    {
      id: 'landuse-school',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landuse',
      minzoom: 12,
      filter: ['==', ['get', 'class'], 'school'],
      paint: { 'fill-color': p.school, 'fill-opacity': 0.8 },
    },
    {
      id: 'landuse-hospital',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'landuse',
      minzoom: 12,
      filter: ['==', ['get', 'class'], 'hospital'],
      paint: { 'fill-color': p.hospital, 'fill-opacity': 0.8 },
    },
    // Aeroways are deliberately absent: the wide runway polygon reads as a glitch at city zoom.
    ...roadLayers(p),
    {
      id: 'rail',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: 11,
      filter: ['all', ['==', ['get', 'class'], 'rail'], ['!=', ['get', 'subclass'], 'tram']],
      paint: {
        'line-color': p.rail,
        'line-width': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 16, 1.6],
        'line-dasharray': [4, 3],
      },
    },
    {
      id: 'building',
      type: 'fill',
      source: 'openmaptiles',
      'source-layer': 'building',
      minzoom: 14,
      paint: {
        'fill-color': p.building,
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 14, 0.35, 16, 0.85],
        'fill-outline-color': p.buildingEdge,
      },
    },
    {
      id: 'building-3d',
      type: 'fill-extrusion',
      source: 'openmaptiles',
      'source-layer': 'building',
      minzoom: 15,
      filter: ['!=', ['get', 'hide_3d'], true],
      paint: {
        'fill-extrusion-color': p.building3d,
        'fill-extrusion-height': [
          'interpolate',
          ['linear'],
          ['zoom'],
          15,
          0,
          15.6,
          ['coalesce', ['get', 'render_height'], 0],
        ],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 0.55],
      },
    },
    {
      id: 'boundary-state',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'boundary',
      filter: ['==', ['get', 'admin_level'], 4],
      paint: { 'line-color': p.boundary, 'line-width': 1, 'line-dasharray': [2, 2], 'line-opacity': 0.7 },
    },
    {
      id: 'boundary-city',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'boundary',
      minzoom: 9,
      filter: ['==', ['get', 'admin_level'], 6],
      paint: { 'line-color': p.boundary, 'line-width': 0.8, 'line-dasharray': [3, 3], 'line-opacity': 0.5 },
    },
    labelLayer(p, {
      id: 'label-suburb',
      sourceLayer: 'place',
      filter: ['in', ['get', 'class'], ['literal', ['suburb', 'neighbourhood', 'quarter']]],
      minzoom: 11.5,
      size: ['interpolate', ['linear'], ['zoom'], 11.5, 10.5, 15, 13],
      color: p.labelMuted,
      letterSpacing: 0.04,
    }),
    labelLayer(p, {
      id: 'label-village',
      sourceLayer: 'place',
      filter: ['in', ['get', 'class'], ['literal', ['village', 'hamlet']]],
      minzoom: 11,
      size: 10.5,
      color: p.labelMuted,
    }),
    labelLayer(p, {
      id: 'label-town',
      sourceLayer: 'place',
      filter: ['==', ['get', 'class'], 'town'],
      minzoom: 9,
      size: ['interpolate', ['linear'], ['zoom'], 9, 11, 14, 15],
      color: p.labelMuted,
    }),
    labelLayer(p, {
      id: 'label-city',
      sourceLayer: 'place',
      filter: ['in', ['get', 'class'], ['literal', ['city', 'state']]],
      minzoom: 7,
      size: ['interpolate', ['linear'], ['zoom'], 7, 12, 10, 16, 14, 22],
      color: p.label,
      font: FONT_BOLD,
      letterSpacing: 0.01,
      halo: 1.8,
    }),
    labelLayer(p, {
      id: 'road-label-minor',
      sourceLayer: 'transportation_name',
      filter: ['in', ['get', 'class'], ['literal', ['minor', 'service', 'track']]],
      minzoom: 15,
      size: 10.5,
      color: p.roadLabel,
      halo: 1.2,
    }),
    labelLayer(p, {
      id: 'road-label-major',
      sourceLayer: 'transportation_name',
      filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary']]],
      minzoom: 12,
      size: ['interpolate', ['linear'], ['zoom'], 12, 10.5, 16, 12.5],
      color: p.roadLabel,
      halo: 1.3,
    }),
    {
      id: 'transit-stops',
      type: 'circle',
      source: 'openmaptiles',
      'source-layer': 'poi',
      minzoom: 14,
      filter: ['all', ['==', ['get', 'class'], 'railway'], ['==', ['get', 'subclass'], 'station']],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 3, 17, 6],
        'circle-color': p.water === '#cfe2dd' ? '#1d6fd1' : '#6aa8f2',
        'circle-stroke-color': p.land,
        'circle-stroke-width': 1.5,
      },
    },
  ];
  return {
    version: 8,
    name: p.name,
    sources: SOURCE,
    sprite: SPRITE,
    glyphs: GLYPHS,
    layers,
  };
}

const outDir = resolve(process.cwd(), 'apps/web/public/map');
mkdirSync(outDir, { recursive: true });
writeFileSync(resolve(outDir, 'zephyr-light.json'), `${JSON.stringify(build(LIGHT), null, 1)}\n`);
writeFileSync(resolve(outDir, 'zephyr-dark.json'), `${JSON.stringify(build(DARK), null, 1)}\n`);
console.log('Wrote apps/web/public/map/zephyr-light.json and zephyr-dark.json');
