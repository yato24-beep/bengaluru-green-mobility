# `packages/routing`

Multi-modal, carbon-optimised transit and road routing for Bengaluru Green Mobility (`SB_S2`).

## Default Engine vs. Experimental `minotor`

- **Default engine (`planRoutes` in `search/planRoutes.ts`)**: Custom bi-objective `(arrivalTime, CO2e)` Pareto search (`multiLabelSearch.ts`). This is the **default** engine wired into `routing.worker.ts`.
- **Experimental `minotor` (`search/planRoutesMinotor.ts`, `graph/buildMinotorBundle.ts`)**: **Frozen as experimental** and **not** wired into the app.
  - Greener routes are worse on **8/10 pilot trips** compared to the default engine (because RAPTOR optimizes `(arrivalTime, transfers)` rather than `(arrivalTime, CO2e)`).
  - Unconstrained build peak memory is slightly above **512 MB** (requires tight per-step heap caps).
  - Its comparison suite is separated into `npm run test:experimental` so `npm test` does not load both engines in one process.

---

## Usage Example for Person A (Web Worker)

### 1. Initialize Worker & Load Bundle

```ts
import type {
  WorkerRequestMessage,
  WorkerResponseMessage,
} from 'packages/routing/search/routing.worker';
import type { ApiError, PlanRequest, PlannedRoute } from 'packages/routing/graph/tempTypes';

const worker = new Worker(
  new URL('../../../packages/routing/search/routing.worker.ts', import.meta.url),
  { type: 'module' }
);

// Load Person B's serialized bundle (or send { type: 'INIT_DEMO_BUNDLE' } for simulated 6-stop demo)
worker.postMessage({ type: 'INIT_BUNDLE', bundle: serializedBundle } satisfies WorkerRequestMessage);
```

### 2. Request & Response Shapes

```ts
const request: PlanRequest = {
  origin: { lat: 12.9767, lon: 77.5713, label: 'Majestic' },
  destination: { lat: 12.961, lon: 77.6387, label: 'Domlur' },
  departAt: '2026-12-07T08:30:00+05:30', // ISO timestamp (Asia/Kolkata or explicit offset)
  maxWalkMeters: 1500,
  maxTransfers: 3,
  enabledModes: ['walk', 'bus', 'metro', 'cab', 'auto', 'two_wheeler', 'cycle'],
  preference: 0.5, // 0 = greenest, 1 = fastest
};

worker.postMessage({ type: 'PLAN_ROUTES', id: 'req-1', request } satisfies WorkerRequestMessage);

worker.onmessage = (e: MessageEvent<WorkerResponseMessage>) => {
  if (e.data.type !== 'PLAN_RESULT') return;
  const res: PlannedRoute[] | ApiError = e.data.result;
  if (!Array.isArray(res)) {
    // Handle ApiError: { code, message, retryable, provider? }
    console.error(res.code, res.message);
    return;
  }
  // res is Pareto-sorted PlannedRoute[]:
  // [{ id, label: 'Greenest'|'Balanced'|'Fastest'|'Alternative',
  //    departureAt, arrivalAt, durationSeconds, distanceMeters,
  //    co2eGrams, transfers, walkMeters, legs, assumptions, dataQuality }]
};
```

### 3. Possible `ApiError` Codes

| `code` | Meaning | `retryable` |
|---|---|---|
| `BUNDLE_NOT_LOADED` | `PLAN_ROUTES` called before `INIT_BUNDLE` / `INIT_DEMO_BUNDLE` | `true` |
| `ARRIVE_BY_NOT_SUPPORTED` | `arriveBy` was provided (only `departAt` is supported) | `false` |
| `NO_MODES_ENABLED` | `enabledModes` array is empty | `false` |
| `INVALID_DEPART_AT` | `departAt` is not a valid ISO-8601 timestamp | `false` |
| `DATE_OUTSIDE_FEED_RANGE` | `departAt` date falls outside the feed's `[feedStart, feedEnd]` | `false` |
| `MISSING_EMISSION_FACTOR` | All candidate modes had a missing (`null`) carbon factor | `false` |
| `NO_SCHEDULED_ROUTE` | No feasible transit/walk/road route found in the 3h window | `false` |
| `SEARCH_CAP_EXCEEDED` | Expansion cap (`200,000`) hit with 0 completed routes | `false` |
