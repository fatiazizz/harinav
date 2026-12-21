import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { env } from './config/env.js';
import { logger } from './lib/logger.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { requireSameOrigin } from './middleware/originCheck.js';
import {
  createRateLimiters,
  defaultRateLimits,
  type RateLimitConfig,
} from './middleware/rateLimits.js';
import { loadSession } from './middleware/session.js';
import { authRouter } from './modules/auth/authRoutes.js';
import { planningRouter } from './modules/planning/planningRoutes.js';
import { navigationRouter } from './modules/navigation/navigationRoutes.js';
import { preferenceRouter } from './modules/preferences/preferenceRoutes.js';
import { savedPlaceRouter } from './modules/places/savedPlaceRoutes.js';
import { systemRouter } from './modules/system/systemRoutes.js';
import { tripRouter } from './modules/trips/tripRoutes.js';
import { workflowRouter } from './modules/workflows/workflowRoutes.js';

export interface AppOptions {
  rateLimits?: Partial<RateLimitConfig>;
}

export function createApp(options: AppOptions = {}) {
  const limits = createRateLimiters({ ...defaultRateLimits(env.NODE_ENV), ...options.rateLimits });
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  app.use(helmet());
  app.use(express.json({ limit: '50kb' }));
  app.use(cookieParser());
  // Request logs contain only method, path (no query string) and status.
  app.use(
    pinoHttp({
      logger,
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  app.use('/api', loadSession);
  app.use('/api', requireSameOrigin);
  app.use('/api', systemRouter);
  app.use('/api', authRouter({ login: limits.login, register: limits.register }));
  app.use('/api', preferenceRouter);
  app.use('/api', savedPlaceRouter);
  app.use('/api', planningRouter(limits));
  app.use('/api', workflowRouter(limits));
  app.use('/api', tripRouter);
  app.use('/api', navigationRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
