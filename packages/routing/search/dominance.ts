import { ROUTING_CAPS } from '../graph/config';
import type { SearchLabel } from './label';

/**
 * Label A dominates B iff:
 * 1) Same node and equivalent trip state (same activeTripIdx and transit-used state
 *    so both can make the exact same future connections),
 * 2) A is no worse than B in arrivalSec, co2eGrams, transfers, and walkMeters,
 * 3) A is strictly better in at least one metric, OR identical in all four (keep one).
 */
export function dominates(a: SearchLabel, b: SearchLabel): boolean {
  if (a.stopIdx !== b.stopIdx) return false;
  if (a.activeTripIdx !== b.activeTripIdx) return false;
  if (a.hasUsedTransit !== b.hasUsedTransit) return false;

  return (
    a.arrivalSec <= b.arrivalSec &&
    a.co2eGrams <= b.co2eGrams &&
    a.transfers <= b.transfers &&
    a.walkMeters <= b.walkMeters
  );
}

/**
 * Bounded Pareto label bag per stop.
 * When trimming to `maxLabels`, ALWAYS retains the fastest (min arrivalSec)
 * and greenest (min co2eGrams) labels.
 */
export class LabelBag {
  private labels: SearchLabel[] = [];
  private readonly maxLabels: number;

  constructor(maxLabels: number = ROUTING_CAPS.MAX_LABELS_PER_STOP) {
    this.maxLabels = Math.max(2, maxLabels);
  }

  insert(candidate: SearchLabel): boolean {
    for (const existing of this.labels) {
      if (dominates(existing, candidate)) {
        return false;
      }
    }

    // Remove labels dominated by candidate
    this.labels = this.labels.filter((existing) => !dominates(candidate, existing));
    this.labels.push(candidate);

    if (this.labels.length <= this.maxLabels) {
      return true;
    }

    this.labels = trimRetainingExtremes(this.labels, this.maxLabels);
    return this.labels.some((l) => l.id === candidate.id);
  }

  getAll(): readonly SearchLabel[] {
    return this.labels;
  }

  size(): number {
    return this.labels.length;
  }
}

function trimRetainingExtremes(labels: SearchLabel[], maxLabels: number): SearchLabel[] {
  if (labels.length <= maxLabels) return labels;

  let fastest = labels[0]!;
  let greenest = labels[0]!;
  let maxTime = labels[0]!.arrivalSec;
  let maxCo2 = labels[0]!.co2eGrams;

  for (const l of labels) {
    if (l.arrivalSec < fastest.arrivalSec || (l.arrivalSec === fastest.arrivalSec && l.co2eGrams < fastest.co2eGrams)) {
      fastest = l;
    }
    if (l.co2eGrams < greenest.co2eGrams || (l.co2eGrams === greenest.co2eGrams && l.arrivalSec < greenest.arrivalSec)) {
      greenest = l;
    }
    if (l.arrivalSec > maxTime) maxTime = l.arrivalSec;
    if (l.co2eGrams > maxCo2) maxCo2 = l.co2eGrams;
  }

  const kept: SearchLabel[] = [fastest];
  const keptIds = new Set<number>([fastest.id]);
  if (!keptIds.has(greenest.id)) {
    kept.push(greenest);
    keptIds.add(greenest.id);
  }

  const timeSpan = maxTime - fastest.arrivalSec;
  const co2Span = maxCo2 - greenest.co2eGrams;

  const rest = labels
    .filter((l) => !keptIds.has(l.id))
    .sort((a, b) => {
      const scoreA =
        (timeSpan > 0 ? (a.arrivalSec - fastest.arrivalSec) / timeSpan : 0) +
        (co2Span > 0 ? (a.co2eGrams - greenest.co2eGrams) / co2Span : 0);
      const scoreB =
        (timeSpan > 0 ? (b.arrivalSec - fastest.arrivalSec) / timeSpan : 0) +
        (co2Span > 0 ? (b.co2eGrams - greenest.co2eGrams) / co2Span : 0);
      return scoreA - scoreB;
    });

  for (const l of rest) {
    if (kept.length >= maxLabels) break;
    kept.push(l);
  }

  return kept;
}
