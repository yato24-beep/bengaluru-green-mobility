import { describe, expect, it } from 'vitest';
import { chooseIntervention } from '../apps/api/src/admin/interventions.js';

describe('transit gap rule engine', () => {
  it('suggests more frequent service when a stop is close but infrequent', () => {
    const { intervention, reason } = chooseIntervention(
      { nearestBusM: 120, nearestMetroM: 2400, busHeadwayMin: 32, metroHeadwayMin: null },
      true,
    );
    expect(intervention).toBe('higher_frequency');
    expect(reason).toContain('32 min');
  });

  it('does not blame the walk when a stop is metres away', () => {
    const { intervention, reason } = chooseIntervention(
      { nearestBusM: 25, nearestMetroM: 249, busHeadwayMin: 15, metroHeadwayMin: 8 },
      true,
    );
    expect(intervention).toBe('service_coverage');
    expect(reason).toContain('25 m');
    expect(reason).not.toContain('walk');
  });

  it('blames access when service exists only beyond a comfortable walk', () => {
    const { intervention, reason } = chooseIntervention(
      { nearestBusM: 640, nearestMetroM: 3200, busHeadwayMin: 12, metroHeadwayMin: null },
      true,
    );
    expect(intervention).toBe('first_last_mile');
    expect(reason).toContain('640 m');
    expect(reason).toContain('3200 m');
  });

  it('asks for a new route when nothing serves the area', () => {
    const { intervention, reason } = chooseIntervention(
      { nearestBusM: 2400, nearestMetroM: 5000, busHeadwayMin: null, metroHeadwayMin: null },
      true,
    );
    expect(intervention).toBe('new_route');
    expect(reason).toContain('no usable service');
  });

  it('reports missing network data instead of inventing a gap', () => {
    const { intervention, reason } = chooseIntervention(
      { nearestBusM: null, nearestMetroM: null, busHeadwayMin: null, metroHeadwayMin: null },
      false,
    );
    expect(intervention).toBe('new_route');
    expect(reason).toContain('not loaded');
  });

  it('varies the suggestion across different distance and headway combinations', () => {
    const seen = new Set(
      [
        { nearestBusM: 25, nearestMetroM: 249, busHeadwayMin: 15, metroHeadwayMin: 8 },
        { nearestBusM: 200, nearestMetroM: 4000, busHeadwayMin: 35, metroHeadwayMin: null },
        { nearestBusM: 650, nearestMetroM: 4000, busHeadwayMin: 10, metroHeadwayMin: null },
        { nearestBusM: 2000, nearestMetroM: 6000, busHeadwayMin: null, metroHeadwayMin: null },
      ].map((near) => chooseIntervention(near, true).intervention),
    );
    expect(seen.size).toBe(4);
  });
});
