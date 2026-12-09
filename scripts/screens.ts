/**
 * Visual QA captures. Run against a dev server:  npx tsx scripts/screens.ts
 * Writes PNGs to .tmp/shots and prints console errors.
 */
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const BASE = process.env.WEB_URL ?? 'http://127.0.0.1:5173';
const OUT = '.tmp/shots';
mkdirSync(OUT, { recursive: true });

const errors: string[] = [];

async function open(context: BrowserContext, path = '/', track = true): Promise<Page> {
  const page = await context.newPage();
  if (track) page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${path}: ${message.text()}`);
  });
  if (track) page.on('pageerror', (error) => errors.push(`${path}: ${error.message}`));
  if (track)
    page.on('response', (response) => {
      if (response.status() >= 500) errors.push(`${path}: ${response.status()} ${response.url()}`);
    });
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);
  return page;
}

/** JPEG keeps the files reviewable at full size; PNG copies blow past 1 MB. */
async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  await page.screenshot({ path: `${OUT}/${name}.jpg`, type: 'jpeg', quality: 80, fullPage });
}

async function typeTrip(page: Page, from: string, to: string): Promise<void> {
  // Mobile renders the desktop card hidden too; only act on the visible pair.
  const inputs = page.locator('input[role="combobox"]:visible');
  await inputs.nth(0).click();
  await inputs.nth(0).fill(from);
  await page.waitForTimeout(1200);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  // Dismiss the suggestion list so it cannot cover the To field.
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await inputs.nth(1).click();
  await inputs.nth(1).fill(to);
  await page.waitForTimeout(1200);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(5000);
}

async function main(): Promise<void> {
  const browser = await chromium.launch();

  const light = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'light',
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });

  const first = await open(light);
  await shot(first, '01-first-load-light');
  const firstDark = await open(dark);
  await shot(firstDark, '02-first-load-dark');

  const typed = await open(light);
  await typeTrip(typed, 'MG Road', 'Indiranagar');
  await shot(typed, '03-results-light');

  const typedDark = await open(dark);
  await typeTrip(typedDark, 'MG Road', 'Indiranagar');
  await shot(typedDark, '04-results-dark');

  // Scripted states: intercept only /api/route so the rest of the app stays real.
  const warmingPage = await open(light, '/', false);
  await warmingPage.route('**/api/route', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: { code: 'SERVER_WARMING', message: 'Waking the server', retryable: true },
      }),
    }),
  );
  await typeTrip(warmingPage, 'MG Road', 'Indiranagar');
  await shot(warmingPage, '09-warming');

  const noRoutePage = await open(light, '/', false);
  await noRoutePage.route('**/api/route', (route) =>
    route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'NO_ROUTE_WITH_MODES',
          message: 'No route with these modes',
          hint: 'Turn on another mode',
        },
      }),
    }),
  );
  await typeTrip(noRoutePage, 'MG Road', 'Indiranagar');
  await shot(noRoutePage, '10-no-route');

  const phone = await open(mobile);
  await shot(phone, '05-mobile-light');
  await typeTrip(phone, 'MG Road', 'Indiranagar');
  await shot(phone, '05b-mobile-results');

  const phoneDark = await browser.newContext({
    viewport: { width: 390, height: 844 },
    colorScheme: 'dark',
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
  });
  const phoneD = await open(phoneDark);
  await shot(phoneD, '06-mobile-dark');

  const admin = await open(light, '/admin');
  await shot(admin, '07-admin-light');

  const methodology = await open(light, '/methodology');
  await shot(methodology, '08-methodology-light');

  await browser.close();

  if (errors.length > 0) {
    console.log(`Console errors (${errors.length}):`);
    for (const error of [...new Set(errors)].slice(0, 20)) console.log(`  ${error}`);
  } else {
    console.log('No console errors.');
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
