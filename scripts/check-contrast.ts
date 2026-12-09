/**
 * WCAG contrast check for every token pair the UI actually uses.
 * Fails CI when a pair drops below 4.5:1 (text) or 3:1 (large text / UI).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(process.cwd(), 'apps/web/src/styles/tokens.css'), 'utf8');

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`Selector ${selector} not found`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  const body = css.slice(open + 1, close);
  const tokens: Record<string, string> = {};
  for (const match of body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/gi)) {
    tokens[match[1]!] = match[2]!.trim();
  }
  return tokens;
}

const light = block(':root');
const dark = { ...light, ...block("[data-theme='dark']") };

function luminance(hex: string): number {
  const value = hex.replace('#', '');
  const channels = [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [high, low] = la > lb ? [la, lb] : [lb, la];
  return (high + 0.05) / (low + 0.05);
}

const pairs: Array<[string, string, number, string]> = [
  ['text', 'bg', 4.5, 'body text on page'],
  ['text', 'surface', 4.5, 'text on cards'],
  ['text', 'surface-raised', 4.5, 'text on inputs'],
  ['text-muted', 'bg', 4.5, 'muted text on page'],
  ['text-muted', 'surface', 4.5, 'muted text on cards'],
  ['text-muted', 'surface-raised', 4.5, 'muted text on inputs'],
  ['text-muted', 'surface-sunken', 4.5, 'muted text on sunken rows'],
  ['accent-text', 'surface', 4.5, 'signal-orange labels on cards'],
  ['accent-text', 'bg', 4.5, 'signal-orange labels on page'],
  ['accent', 'bg', 3, 'signal-orange rule/dot on page'],
  ['on-primary', 'primary', 4.5, 'button label'],
  ['primary', 'surface', 4.5, 'links on cards'],
  ['primary', 'primary-soft', 4.5, 'chips'],
  ['accent', 'surface', 3, 'accent text'],
  ['danger', 'surface', 4.5, 'error text'],
  ['warning', 'surface', 4.5, 'warning text'],
  ['success', 'surface', 4.5, 'success text'],
  ['border', 'surface', 1.2, 'card border (decorative)'],
  ['focus-ring', 'surface', 3, 'focus ring'],
  // Mode colours are used for map lines and icons (UI components, 3:1), always
  // alongside an icon, a step number or a text label — never as the only signal.
  ['mode-walk', 'surface', 3, 'walk line/icon'],
  ['mode-bus', 'surface', 3, 'bus line/icon'],
  ['mode-metro', 'surface', 3, 'metro line/icon'],
  ['mode-car', 'surface', 3, 'car line/icon'],
  ['mode-walk', 'surface-sunken', 3, 'walk line on sunken panel'],
  ['mode-bus', 'surface-sunken', 3, 'bus line on sunken panel'],
  ['mode-metro', 'surface-sunken', 3, 'metro line on sunken panel'],
  ['mode-car', 'surface-sunken', 3, 'car line on sunken panel'],
];

/**
 * The NAQI ramp is a sequential data encoding, not UI text: it fills map cells that
 * carry an ink stroke, a selected-cell badge and a printed band name, and the legend
 * repeats every band as text. Those ratios are reported for the record but do not
 * gate the build, because forcing a 3:1 yellow on paper would make the ramp read as
 * the wrong AQI band.
 */
const dataPairs: Array<[string, string, string]> = [
  ['ramp-1', 'surface', 'Good'],
  ['ramp-2', 'surface', 'Satisfactory'],
  ['ramp-3', 'surface', 'Moderate'],
  ['ramp-4', 'surface', 'Poor'],
  ['ramp-5', 'surface', 'Very Poor'],
  ['ramp-6', 'surface', 'Severe'],
];

let failures = 0;
for (const [themeName, tokens] of [
  ['light', light],
  ['dark', dark],
] as const) {
  console.log(`\n${themeName}`);
  for (const [fg, bg, minimum, description] of pairs) {
    const foreground = tokens[fg];
    const background = tokens[bg];
    if (!foreground || !background) {
      console.error(`  FAIL ${fg} on ${bg}: token missing`);
      failures += 1;
      continue;
    }
    const ratio = contrast(foreground, background);
    const rounded = Math.round(ratio * 100) / 100;
    const ok = ratio >= minimum;
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${fg} on ${bg}: ${rounded}:1 (min ${minimum}) — ${description}`);
    if (!ok) failures += 1;
  }

  console.log(`  data colours (informational)`);
  for (const [fg, bg, label] of dataPairs) {
    const foreground = tokens[fg];
    const background = tokens[bg];
    if (!foreground || !background) continue;
    const ratio = Math.round(contrast(foreground, background) * 100) / 100;
    console.log(`  ····· ${fg} on ${bg}: ${ratio}:1 — ${label} cell fill`);
  }
}

if (failures > 0) {
  console.error(`\n${failures} contrast pair(s) fail WCAG AA. Adjust the hex values in tokens.css.`);
  process.exit(1);
}
console.log('\nAll token pairs pass WCAG AA.');
