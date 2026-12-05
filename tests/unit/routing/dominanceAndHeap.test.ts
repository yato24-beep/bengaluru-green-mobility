import { describe, expect, it } from 'vitest';
import { BinaryHeap } from '../../../packages/routing/search/binaryHeap';
import { LabelBag, dominates } from '../../../packages/routing/search/dominance';
import { reconstructSteps, type SearchLabel } from '../../../packages/routing/search/label';

function makeLabel(overrides: Partial<SearchLabel> = {}): SearchLabel {
  return {
    id: 1,
    stopIdx: 0,
    arrivalSec: 1000,
    co2eGrams: 100,
    transfers: 0,
    walkMeters: 200,
    activeTripIdx: -1,
    hasUsedTransit: false,
    hasFrequencyEstimate: false,
    parent: null,
    step: null,
    ...overrides,
  };
}

describe('Phase 3: Dominance, LabelBag, and BinaryHeap', () => {
  it('enforces 4-metric dominance and equivalent trip state', () => {
    const a = makeLabel({ id: 1, arrivalSec: 900, co2eGrams: 100, transfers: 0, walkMeters: 200 });
    const b = makeLabel({ id: 2, arrivalSec: 1000, co2eGrams: 100, transfers: 0, walkMeters: 200 });
    const c = makeLabel({ id: 3, arrivalSec: 950, co2eGrams: 80, transfers: 0, walkMeters: 200 }); // trades time for CO2
    const d = makeLabel({ id: 4, arrivalSec: 1000, co2eGrams: 100, transfers: 0, walkMeters: 200, activeTripIdx: 7 });

    expect(dominates(a, b)).toBe(true);
    expect(dominates(b, a)).toBe(false);
    expect(dominates(a, c)).toBe(false);
    expect(dominates(c, a)).toBe(false);
    // Incompatible trip state cannot dominate
    expect(dominates(a, d)).toBe(false);
  });

  it('always retains fastest and greenest when trimming LabelBag to cap', () => {
    const bag = new LabelBag(3);
    // Insert 5 mutually non-dominated trade-off labels
    bag.insert(makeLabel({ id: 1, arrivalSec: 1000, co2eGrams: 500 })); // fastest
    bag.insert(makeLabel({ id: 2, arrivalSec: 1100, co2eGrams: 400 }));
    bag.insert(makeLabel({ id: 3, arrivalSec: 1200, co2eGrams: 300 }));
    bag.insert(makeLabel({ id: 4, arrivalSec: 1300, co2eGrams: 200 }));
    bag.insert(makeLabel({ id: 5, arrivalSec: 1400, co2eGrams: 100 })); // greenest

    expect(bag.size()).toBe(3);
    const ids = bag.getAll().map((l) => l.id);
    expect(ids).toContain(1); // fastest retained
    expect(ids).toContain(5); // greenest retained
  });

  it('pops items in ascending order from BinaryHeap', () => {
    const heap = new BinaryHeap<number>((a, b) => a - b);
    for (const v of [42, 7, 19, 3, 25, 3, 100]) {
      heap.push(v);
    }
    const popped: number[] = [];
    while (!heap.isEmpty()) {
      popped.push(heap.pop()!);
    }
    expect(popped).toEqual([3, 3, 7, 19, 25, 42, 100]);
  });

  it('reconstructs steps via parent pointers without copying leg arrays', () => {
    const root = makeLabel({ id: 1, step: null });
    const hop1 = makeLabel({
      id: 2,
      parent: root,
      step: {
        mode: 'walk',
        from: { lat: 12.97, lon: 77.57 },
        to: { lat: 12.98, lon: 77.58 },
        depSec: 0,
        arrSec: 100,
        distanceMeters: 120,
        co2eGrams: 0,
        geometry: [],
        timeSource: 'routed_estimate',
      },
    });
    const hop2 = makeLabel({
      id: 3,
      parent: hop1,
      step: {
        mode: 'metro',
        from: { lat: 12.98, lon: 77.58 },
        to: { lat: 12.98, lon: 77.61 },
        depSec: 180,
        arrSec: 600,
        distanceMeters: 3700,
        co2eGrams: 104.9,
        geometry: [],
        timeSource: 'scheduled',
      },
    });
    const steps = reconstructSteps(hop2);
    expect(steps).toHaveLength(2);
    expect(steps[0]!.mode).toBe('walk');
    expect(steps[1]!.mode).toBe('metro');
  });
});
