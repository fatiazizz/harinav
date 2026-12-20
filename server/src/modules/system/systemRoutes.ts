import { Router } from 'express';
import { env } from '../../config/env.js';
import { checkDatabase } from '../../db/pool.js';
import { ensureSession, pendingGuestSession } from '../../middleware/session.js';
import { guestHasTrips } from '../auth/guestMigration.js';
import { findUserById, getPrivacy } from '../auth/userRepository.js';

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
// For a signed-in user it also says whether guest trips are waiting for a decision (DEC-18).
systemRouter.get('/session', ensureSession, async (req, res) => {
  const session = req.currentSession!;
  const user = session.userId ? await findUserById(session.userId) : null;
  const guestId = user ? await pendingGuestSession(req, res) : null;
  res.json({
    sessionType: session.type,
    expiresAt: session.expiresAt.toISOString(),
    user: user ? { email: user.email } : null,
    privacy: user ? await getPrivacy(user.id) : null,
    guestTripsPending: guestId ? await guestHasTrips(guestId) : false,
  });
});
