/**
 * Post-deploy smoke test. Usage:
 *   npm run smoke -- <api-url> <web-url> "Origin place" "Destination place"
 * No coordinates are hardcoded: the two place names are geocoded live.
 */
const [apiUrl, webUrl, originQuery, destinationQuery] = process.argv.slice(2);

if (!apiUrl || !webUrl || !originQuery || !destinationQuery) {
  console.error('Usage: npm run smoke -- <api-url> <web-url> "From place" "To place"');
  process.exit(2);
}

async function check(name: string, fn: () => Promise<string>): Promise<void> {
  const started = Date.now();
  try {
    const detail = await fn();
    console.log(`OK    ${name} (${Date.now() - started} ms) ${detail}`);
  } catch (error) {
    console.error(`FAIL  ${name}: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  }
}

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function main(): Promise<void> {
  await check('/healthz', async () => {
    await getJson(`${apiUrl}/healthz`);
    return 'alive';
  });

  await check('/readyz', async () => {
    const body = await getJson(`${apiUrl}/readyz`);
    if (!body?.ready) throw new Error(`not ready: ${body?.reason ?? 'unknown'}`);
    return `graph + transit loaded`;
  });

  await check('/api/meta', async () => {
    const body = await getJson(`${apiUrl}/api/meta`);
    return `model ${body.modelVersion}, ${body.stationCount} stations`;
  });

  const geocode = async (query: string) => {
    const results = await getJson(`${apiUrl}/api/geocode?q=${encodeURIComponent(query)}&limit=1`);
    if (!Array.isArray(results) || results.length === 0) throw new Error(`no result for "${query}"`);
    return results[0];
  };

  let origin: any = null;
  let destination: any = null;
  await check('geocode origin', async () => {
    origin = await geocode(originQuery!);
    return origin.label;
  });
  await check('geocode destination', async () => {
    destination = await geocode(destinationQuery!);
    return destination.label;
  });

  if (origin && destination) {
    await check('live route', async () => {
      const response = await fetch(`${apiUrl}/api/route`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          origin: { lat: origin.lat, lon: origin.lon, label: origin.label },
          destination: { lat: destination.lat, lon: destination.lon, label: destination.label },
          modes: ['bus', 'metro'],
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
      const body = JSON.parse(text);
      if (!Array.isArray(body.routes) || body.routes.length === 0) throw new Error('no routes returned');
      const geometryPoints = body.routes[0].legs.reduce(
        (sum: number, leg: any) => sum + leg.geometry.coordinates.length,
        0,
      );
      if (geometryPoints < 4) throw new Error('route geometry is suspiciously short');
      return `${body.routes.length} routes, ${body.routes[0].totalMinutes} min, ${geometryPoints} geometry points`;
    });
  }

  await check('web app', async () => {
    const response = await fetch(webUrl!);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    if (!html.includes('Zephyr')) throw new Error('HTML does not contain the wordmark');
    return `${html.length} bytes`;
  });
}

main();
