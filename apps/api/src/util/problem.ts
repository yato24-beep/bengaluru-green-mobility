import type { FastifyReply } from 'fastify';
import type { ErrorCode } from '@zephyr/shared';

const STATUS: Record<ErrorCode, number> = {
  OUT_OF_SERVICE_AREA: 400,
  NO_WALK_ACCESS: 422,
  NO_ROUTE_WITH_MODES: 422,
  CAR_NOT_ACCESSIBLE: 422,
  DATA_UNAVAILABLE: 503,
  RATE_LIMITED: 429,
  SERVER_WARMING: 503,
  BAD_REQUEST: 400,
  INTERNAL_ERROR: 500,
};

const MESSAGES: Record<ErrorCode, string> = {
  OUT_OF_SERVICE_AREA: 'That point is outside the area Zephyr covers.',
  NO_WALK_ACCESS: 'No walkable street near that pin.',
  NO_ROUTE_WITH_MODES: 'These modes cannot connect those points.',
  CAR_NOT_ACCESSIBLE: 'No drivable road near that pin.',
  DATA_UNAVAILABLE: 'Air quality data is unavailable right now.',
  RATE_LIMITED: 'Too many searches at once.',
  SERVER_WARMING: 'The routing engine is still loading.',
  BAD_REQUEST: 'That request is not valid.',
  INTERNAL_ERROR: 'Something went wrong.',
};

export class ApiProblem extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message?: string,
    readonly hint?: string,
    readonly retryable = false,
  ) {
    super(message ?? MESSAGES[code]);
    this.name = 'ApiProblem';
    this.status = STATUS[code];
  }
}

export function sendProblem(reply: FastifyReply, problem: ApiProblem): FastifyReply {
  return reply.code(problem.status).send({
    error: {
      code: problem.code,
      message: problem.message,
      hint: problem.hint,
      retryable: problem.retryable,
    },
  });
}

export function errorBody(code: ErrorCode, message?: string, hint?: string) {
  return { error: { code, message: message ?? MESSAGES[code], hint } };
}
