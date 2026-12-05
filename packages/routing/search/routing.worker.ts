import {
  hydrateBundle,
  type SerializedTransitBundle,
  type TransitBundle,
} from '../graph/bundle.types';
import { createFakeTransitBundle, createMockDirectionsProvider } from '../graph/fakeNetwork';
import type { ApiError, PlanRequest, PlannedRoute } from '../graph/tempTypes';
import { planRoutes } from './planRoutes';

export type WorkerRequestMessage =
  | { type: 'INIT_BUNDLE'; bundle: SerializedTransitBundle }
  | { type: 'PLAN_ROUTES'; id: string; request: PlanRequest };

export type WorkerResponseMessage =
  | { type: 'BUNDLE_READY'; feedVersion: string }
  | { type: 'PLAN_RESULT'; id: string; result: PlannedRoute[] | ApiError };

let cachedBundle: TransitBundle | null = null;
const directionsProvider = createMockDirectionsProvider();

declare const self: DedicatedWorkerGlobalScope;

if (typeof self !== 'undefined' && typeof self.postMessage === 'function') {
  self.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
    const msg = event.data;
    if (msg.type === 'INIT_BUNDLE') {
      cachedBundle = hydrateBundle(msg.bundle);
      const reply: WorkerResponseMessage = {
        type: 'BUNDLE_READY',
        feedVersion: cachedBundle.manifest.feedVersion,
      };
      self.postMessage(reply);
      return;
    }

    if (msg.type === 'PLAN_ROUTES') {
      const bundle = cachedBundle ?? createFakeTransitBundle();
      const result = await planRoutes(msg.request, {
        bundle,
        directionsProvider,
      });
      const reply: WorkerResponseMessage = {
        type: 'PLAN_RESULT',
        id: msg.id,
        result,
      };
      self.postMessage(reply);
    }
  };
}
