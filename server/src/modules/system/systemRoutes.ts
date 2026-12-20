import { Router } from 'express';
import { env } from '../../config/env.js';
import { checkDatabase } from '../../db/pool.js';
import { ensureSession } from '../../middleware/session.js';

export const systemRouter = Router();

// Health check: reports whether things are configured, never the values.
systemRouter.get('/health', async (_req, res) => {
  const dbOk = await checkDatabase();
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'degraded',
    database: dbOk ? 'ok' : 'error',
    providers: {
      googleMaps: env.GOOGLE_MAPS_SERVER_KEY ? 'configured' : 'missing',
      openai: env.OPENAI_API_KEY ? 'configured' : 'missing',
    },
  });
});

// Returns the caller's session, creating a guest session if there is none (FR-01).
systemRouter.get('/session', ensureSession, (req, res) => {
  const session = req.currentSession!;
  res.json({
    sessionType: session.type,
    expiresAt: session.expiresAt.toISOString(),
    user: null, // filled in once authentication exists (Phase 4)
  });
});
