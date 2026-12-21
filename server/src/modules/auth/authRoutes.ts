import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import {
  endSession,
  forgetGuestSession,
  pendingGuestSession,
  startAuthenticatedSession,
} from '../../middleware/session.js';
import {
  discardGuestSession,
  guestHasTrips,
  guestTrips,
  migrateGuestTrips,
} from './guestMigration.js';
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN, verifyPassword } from './passwords.js';
import {
  createUserWithPrivacy,
  findUserByEmail,
  getPrivacy,
  recordLogin,
  updatePrivacy,
} from './userRepository.js';

const Email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email({ message: 'Please enter a valid email address.' }));
const Password = z
  .string()
  .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
  .max(PASSWORD_MAX, `Use at most ${PASSWORD_MAX} characters.`);

const RegisterRequest = z.strictObject({
  email: Email,
  password: Password,
  // Both are asked at registration; the form starts with both OFF (DEC-32).
  saveTripHistory: z.boolean(),
  savePreferences: z.boolean(),
});
const LoginRequest = z.strictObject({
  email: z.string().trim().max(254),
  password: z.string().max(PASSWORD_MAX),
});
const PrivacyPatch = z
  .strictObject({
    saveTripHistory: z.boolean().optional(),
    savePreferences: z.boolean().optional(),
  })
  .refine(
    (p) => p.saveTripHistory !== undefined || p.savePreferences !== undefined,
    'Nothing to change.',
  );
const MigrateRequest = z.strictObject({
  tripIds: z.array(z.uuid()).min(1).max(50),
  activeTripChoice: z.enum(['account', 'guest']).optional(),
});

const INVALID_LOGIN = 'The email or password is not correct.';

/** Only for signed-in users; guests get 401. */
export const requireUser: RequestHandler = (req, _res, next) => {
  if (!req.currentSession?.userId) {
    return next(new AppError(401, 'not_signed_in', 'Please sign in first.'));
  }
  next();
};

async function countRetainedTrips(userId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    // History only: saved plans are not history and are kept either way (DEC-46 revised).
    'SELECT count(*)::int AS n FROM trips WHERE user_id = $1 AND retain_in_history AND NOT saved_plan',
    [userId],
  );
  return rows[0]!.n;
}

export function authRouter(limits: { login: RequestHandler[]; register: RequestHandler[] }) {
  const router = Router();

  // Registration (FR-02, DEC-17): the account is active at once (no email verification).
  router.post('/auth/register', ...limits.register, async (req, res) => {
    const input = RegisterRequest.parse(req.body);
    const passwordHash = await hashPassword(input.password);
    const client = await pool.connect();
    let userId: string;
    try {
      await client.query('BEGIN');
      userId = await createUserWithPrivacy(client, {
        email: input.email,
        passwordHash,
        privacy: { saveTripHistory: input.saveTripHistory, savePreferences: input.savePreferences },
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if ((err as { code?: string }).code === '23505') {
        throw new AppError(
          409,
          'email_unavailable',
          'This email cannot be used for a new account. If it is yours, sign in instead.',
        );
      }
      throw err;
    } finally {
      client.release();
    }
    await startAuthenticatedSession(req, res, userId, guestHasTrips);
    await recordLogin(userId);
    res.status(201).json({
      user: { email: input.email },
      privacy: { saveTripHistory: input.saveTripHistory, savePreferences: input.savePreferences },
    });
  });

  // Login: one generic message for an unknown email and a wrong password.
  router.post('/auth/login', ...limits.login, async (req, res) => {
    const input = LoginRequest.parse(req.body);
    const user = await findUserByEmail(input.email);
    const ok = await verifyPassword(user?.password_hash ?? null, input.password);
    if (!user || !ok || user.account_status !== 'active') {
      throw new AppError(401, 'invalid_credentials', INVALID_LOGIN);
    }
    await startAuthenticatedSession(req, res, user.id, guestHasTrips);
    await recordLogin(user.id);
    res.json({ user: { email: user.email }, privacy: await getPrivacy(user.id) });
  });

  // Logout revokes the session at once (DEC-16).
  router.post('/auth/logout', async (req, res) => {
    await endSession(req, res);
    res.status(204).end();
  });

  // ------------------------------------------------------------ privacy settings
  router.get('/account/privacy', requireUser, async (req, res) => {
    const userId = req.currentSession!.userId!;
    res.json({ privacy: await getPrivacy(userId), keptTrips: await countRetainedTrips(userId) });
  });

  /**
   * Turning history OFF never deletes anything: existing trips are kept until
   * the user deletes them, and the answer says how many there are (DEC-33).
   */
  router.patch('/account/privacy', requireUser, async (req, res) => {
    const userId = req.currentSession!.userId!;
    const privacy = await updatePrivacy(userId, PrivacyPatch.parse(req.body));
    res.json({ privacy, keptTrips: await countRetainedTrips(userId) });
  });

  // ------------------------------------------------------------ guest trips (DEC-18)
  router.get('/account/guest-trips', requireUser, async (req, res) => {
    const guestId = await pendingGuestSession(req, res);
    const trips = guestId ? await guestTrips(guestId) : [];
    if (guestId && trips.length === 0) {
      await discardGuestSession(guestId);
      forgetGuestSession(res);
    }
    res.json({ trips });
  });

  router.post('/account/guest-trips/migrate', requireUser, async (req, res) => {
    const input = MigrateRequest.parse(req.body);
    const guestId = await pendingGuestSession(req, res);
    if (!guestId) throw new AppError(404, 'no_guest_trips', 'There are no guest trips to move.');
    const result = await migrateGuestTrips(
      req.currentSession!,
      guestId,
      input.tripIds,
      input.activeTripChoice,
    );
    forgetGuestSession(res);
    res.json(result);
  });

  router.post('/account/guest-trips/discard', requireUser, async (req, res) => {
    const guestId = await pendingGuestSession(req, res);
    if (guestId) await discardGuestSession(guestId);
    forgetGuestSession(res);
    res.status(204).end();
  });

  return router;
}
