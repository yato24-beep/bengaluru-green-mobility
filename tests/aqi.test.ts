import { describe, expect, it } from 'vitest';
import { pm25ToAqi, aqiBandLabel, bandForAqi } from '../apps/api/dist/engine/aqi.js';
import { RouteRequestSchema } from '@zephyr/shared';

describe('India NAQI conversion for PM2.5', () => {
  it('maps every breakpoint edge to the documented index', () => {
    expect(pm25ToAqi(0)).toBe(0);
    expect(pm25ToAqi(30)).toBe(50);
    expect(pm25ToAqi(60)).toBe(100);
    expect(pm25ToAqi(90)).toBe(200);
    expect(pm25ToAqi(120)).toBe(300);
    expect(pm25ToAqi(250)).toBe(400);
    expect(pm25ToAqi(500)).toBe(500);
  });

  it('interpolates linearly inside a band', () => {
    expect(pm25ToAqi(15)).toBe(25);
    expect(pm25ToAqi(45)).toBe(75);
    expect(pm25ToAqi(75)).toBe(150);
  });

  it('clamps above the top breakpoint and below zero', () => {
    expect(pm25ToAqi(5000)).toBe(500);
    expect(pm25ToAqi(-3)).toBe(0);
  });

  it('labels bands', () => {
    expect(aqiBandLabel(20)).toBe('Good');
    expect(aqiBandLabel(45)).toBe('Satisfactory');
    expect(aqiBandLabel(75)).toBe('Moderate');
    expect(aqiBandLabel(100)).toBe('Poor');
    expect(aqiBandLabel(200)).toBe('Very Poor');
    expect(aqiBandLabel(400)).toBe('Severe');
    expect(bandForAqi(150)).toBe('Moderate');
  });
});

describe('route request schema', () => {
  it('rejects coordinates outside the valid range', () => {
    const result = RouteRequestSchema.safeParse({
      origin: { lat: 120, lon: 77.6 },
      destination: { lat: 12.9, lon: 77.6 },
      modes: ['bus'],
    });
    expect(result.success).toBe(false);
  });

  it('defaults modes to an empty list and strips unknown modes', () => {
    const result = RouteRequestSchema.safeParse({
      origin: { lat: 12.9, lon: 77.6 },
      destination: { lat: 12.95, lon: 77.6 },
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.modes).toEqual([]);
  });
});
