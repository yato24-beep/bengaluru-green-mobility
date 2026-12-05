/**
 * Single configuration file for all hard routing and memory caps.
 * Searches must abort with a typed ApiError rather than exceed a hard cap.
 */

export const ROUTING_CAPS = {
  /** Maximum non-dominated labels retained per stop. */
  MAX_LABELS_PER_STOP: 5,
  /** Maximum transit transfers allowed in a single journey. */
  MAX_TRANSFERS: 3,
  /** Maximum walking distance (meters) per walking leg (or lower user limit). */
  MAX_WALK_LEG_METERS: 1500,
  /** Maximum total journey duration in seconds (3 hours). */
  MAX_JOURNEY_SECONDS: 3 * 3600,
  /** Active service / departure search window in seconds (3 hours). */
  SEARCH_WINDOW_SECONDS: 3 * 3600,
  /** Maximum label expansions before aborting search. */
  MAX_EXPANSIONS: 200_000,
  /** Hard memory ceiling in MB (browser, tests, and scripts). */
  MEMORY_HARD_LIMIT_MB: 512,
  /** Target memory ceiling in MB. */
  MEMORY_TARGET_MB: 200,
  /** Default minimum transfer buffer (seconds) when changing trips. */
  DEFAULT_TRANSFER_BUFFER_SECONDS: 180,
  /** Default walking speed (m/s) for fallback/access estimation. */
  WALK_SPEED_MPS: 1.25,
  /** Default cycling speed (m/s, ~15 km/h) for fallback estimation. */
  CYCLE_SPEED_MPS: 4.17,
  /** Maximum detour multiplier relative to the fastest candidate (e.g. 2.5x). */
  MAX_DETOUR_MULTIPLIER: 2.5,
  /** Minimum extra duration (seconds) before detour pruning triggers (30 min). */
  MAX_DETOUR_EXTRA_SECONDS: 30 * 60,
} as const;
