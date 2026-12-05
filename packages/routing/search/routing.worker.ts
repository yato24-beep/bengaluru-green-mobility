import type { FactorRegistry } from '../../carbon/factors/factorRegistry';
import {
  hydrateBundle,
  type DirectionsProvider,
  type SerializedTransitBundle,
  type TransitBundle,
} from '../graph/bundle.types';
import { createFakeTransitBundle, createMockDirectionsProvider } from '../graph/fakeNetwork';
import type { ApiError, PlanRequest, PlannedRoute } from '../graph/tempTypes';
import { planRoutes } from './planRoutes';

export type WorkerRequestMessage =
  | { type: 'INIT_BUNDLE'; bundle: SerializedTransitBundle }
  | { type: 'INIT_DEMO_BUNDLE' }
  | { type: 'PLAN_ROUTES'; id: string; request: PlanRequest };

export type WorkerResponseMessage =
  | { type: 'BUNDLE_READY'; feedVersion: string; simulated: boolean }
  | { type: 'PLAN_RESULT'; id: string; result: PlannedRoute[] | ApiError };

/**
 * Creates a stateful Web Worker message handler with an injected real DirectionsProvider.
 * Never falls back to fake data unless `INIT_DEMO_BUNDLE` is explicitly requested.
 */
export function createRoutingWorkerHandler(
  directionsProvider: DirectionsProvider,
  factorRegistry?: FactorRegistry
) {
  let cachedBundle: TransitBundle | null = null;
  let isDemoMode = false;

  return async function handleMessage(
    msg: WorkerRequestMessage
  ): Promise<WorkerResponseMessage> {
    if (msg.type === 'INIT_BUNDLE') {
      cachedBundle = hydrateBundle(msg.bundle);
      isDemoMode = false;
      return {
        type: 'BUNDLE_READY',
        feedVersion: cachedBundle.manifest.feedVersion,
        simulated: false,
      };
    }

    if (msg.type === 'INIT_DEMO_BUNDLE') {
      cachedBundle = createFakeTransitBundle();
      isDemoMode = true;
      return {
        type: 'BUNDLE_READY',
        feedVersion: cachedBundle.manifest.feedVersion,
        simulated: true,
      };
    }

    if (!cachedBundle) {
      return {
        type: 'PLAN_RESULT',
        id: msg.id,
        result: {
          code: 'BUNDLE_NOT_LOADED',
          message:
            'No transit bundle loaded in routing worker. Send INIT_BUNDLE (or INIT_DEMO_BUNDLE for simulated demo) first.',
          retryable: true,
        },
      };
    }

    const result = await planRoutes(msg.request, {
      bundle: cachedBundle,
      directionsProvider,
      factorRegistry,
    });

    if (isDemoMode && Array.isArray(result)) {
      for (const route of result) {
        route.assumptions.push('SIMULATED: Computed on fake 6-stop demo network.');
      }
    }

    return {
      type: 'PLAN_RESULT',
      id: msg.id,
      result,
    };
  };
}

declare const self: DedicatedWorkerGlobalScope;

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  const handler = createRoutingWorkerHandler(createMockDirectionsProvider());
  self.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
    const reply = await handler(event.data);
    self.postMessage(reply);
  };
}
