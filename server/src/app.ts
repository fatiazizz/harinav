import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { logger } from './lib/logger.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { loadSession } from './middleware/session.js';
import { systemRouter } from './modules/system/systemRoutes.js';

export function createApp() {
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
  app.use('/api', systemRouter);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
