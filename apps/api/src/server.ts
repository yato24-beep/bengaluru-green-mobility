import Fastify, { type FastifyBaseLogger, type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { env, allowedOrigins } from './config/env.js';
import { logger } from './util/logger.js';
import { publicRoutes } from './routes/public.js';
import { adminRoutes, primeInsights } from './routes/admin.js';
import { internalRoutes } from './routes/internal.js';
import { bootstrap, runtime } from './state.js';
import { getStore } from './db/store.js';
import { flushEvents } from './events.js';
import { airService } from './services/air.js';

export async function buildServer() {
  const app = Fastify({
    loggerInstance: logger as unknown as FastifyBaseLogger,
    trustProxy: true,
    bodyLimit: 64 * 1024,
    disableRequestLogging: false,
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, {
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin) || allowedOrigins.includes('*')) return callback(null, true);
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['content-type', 'authorization', 'x-cron-secret'],
    maxAge: 600,
  });
  await app.register(rateLimit, {
    max: Number(process.env.RATE_LIMIT_MAX ?? 240),
    timeWindow: process.env.RATE_LIMIT_WINDOW ?? '1 minute',
    allowList: [],
    keyGenerator: (request) => request.ip,
    // The plugin throws whatever this returns, so it has to be an Error that carries
    // statusCode 429: a plain object reached the error handler with no status and was
    // reported as a 500.
    errorResponseBuilder: () => {
      const error = new Error('Too many requests.') as FastifyError;
      error.statusCode = 429;
      error.code = 'RATE_LIMITED';
      return error;
    },
  });

  app.setErrorHandler((rawError, request, reply) => {
    const error = rawError as FastifyError;
    if ((error as { statusCode?: number }).statusCode === 429) {
      return reply.code(429).send({
        error: { code: 'RATE_LIMITED', message: 'Too many requests.', retryable: true },
      });
    }
    logger.error({ err: error.message, url: request.url }, 'unhandled route error');
    return reply.code(error.statusCode ?? 500).send({
      error: {
        code: error.statusCode === 400 ? 'BAD_REQUEST' : 'INTERNAL_ERROR',
        message: error.statusCode === 400 ? 'That request is not valid.' : 'Something went wrong.',
      },
    });
  });

  await publicRoutes(app);
  await adminRoutes(app);
  await internalRoutes(app);

  app.setNotFoundHandler((request, reply) =>
    reply.code(404).send({ error: { code: 'BAD_REQUEST', message: `No route for ${request.url}` } }),
  );

  return app;
}

async function main(): Promise<void> {
  const app = await buildServer();
  await app.listen({ port: env.PORT, host: env.HOST });
  logger.info({ port: env.PORT, host: env.HOST, env: env.NODE_ENV }, 'zephyr api listening');

  // Bootstrap after binding so /healthz answers instantly while the graph loads.
  // The insight cards are then precomputed, so the dashboard shows them on open.
  void bootstrap()
    .then(() => primeInsights())
    .catch((error) => {
      logger.error({ error: error instanceof Error ? error.stack : error }, 'bootstrap failed');
    });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    const timeout = setTimeout(() => process.exit(1), 10_000);
    try {
      await app.close();
      await flushEvents().catch(() => undefined);
      await getStore().close().catch(() => undefined);
      void airService;
      void runtime;
      clearTimeout(timeout);
      process.exit(0);
    } catch (error) {
      logger.error({ error: error instanceof Error ? error.message : error }, 'shutdown failed');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

const isDirectRun = process.argv[1]?.replace(/\\/g, '/').endsWith('server.js') ||
  process.argv[1]?.replace(/\\/g, '/').endsWith('server.ts');

if (isDirectRun) {
  main().catch((error) => {
    logger.error({ error: error instanceof Error ? error.stack : error }, 'failed to start');
    process.exit(1);
  });
}
