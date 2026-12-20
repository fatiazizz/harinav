import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { ensureSession } from '../../middleware/session.js';
import { confirmTrip, discardUnstarted, getTrip } from '../trips/tripRepository.js';
import { getNavigation, locationUpdate, startNavigation, stopAction } from './navigationService.js';

/** One browser position. Coordinates are never logged (SECURITY_PRIVACY §3). */
const FixRequest = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).max(100_000),
});

const tripId = (raw: unknown) => {
  const id = z.uuid().safeParse(raw);
  if (!id.success) throw new AppError(404, 'not_found', 'Trip not found.');
  return id.data;
};

/** Live navigation (CP7, FR-12): start, location updates, the user's stop actions, restore. */
export const navigationRouter = Router();

navigationRouter.post('/trips/:id/start', ensureSession, async (req, res) => {
  const { location } = z.strictObject({ location: FixRequest }).parse(req.body ?? {});
  res.json({
    navigation: await startNavigation(req.currentSession!, tripId(req.params.id), location),
  });
});

/**
 * "Start navigation" straight from a planned route (R09): starting is the user's explicit
 * confirmation of the validated plan, but nothing is saved as a reusable plan. The trip
 * record exists only so navigation survives a refresh and can reroute; when it ends, the
 * history setting decides whether it is kept (DEC-33). If navigation cannot start, the
 * record is removed and the same plan can be started or saved again.
 */
navigationRouter.post('/trips/navigate', ensureSession, async (req, res) => {
  const { workflowId, location } = z
    .strictObject({ workflowId: z.uuid(), location: FixRequest })
    .parse(req.body ?? {});
  const session = req.currentSession!;
  const { trip, created } = await confirmTrip(session, workflowId, { save: false });
  if (!created) {
    // A repeated click: the same navigation, never a second one.
    const existing = await getTrip(session, trip.id);
    if (existing?.status === 'active') {
      res.json({ navigation: await getNavigation(session, trip.id) });
      return;
    }
    if (existing?.savedPlan || existing?.status !== 'planned') {
      throw new AppError(409, 'plan_not_confirmable', 'This plan was already used.');
    }
  }
  try {
    res.status(201).json({ navigation: await startNavigation(session, trip.id, location) });
  } catch (err) {
    await discardUnstarted(session, trip.id).catch(() => undefined);
    throw err;
  }
});

navigationRouter.get('/trips/:id/navigation', ensureSession, async (req, res) => {
  res.json({ navigation: await getNavigation(req.currentSession!, tripId(req.params.id)) });
});

navigationRouter.post('/trips/:id/location', ensureSession, async (req, res) => {
  const fix = FixRequest.parse(req.body);
  res.json({ navigation: await locationUpdate(req.currentSession!, tripId(req.params.id), fix) });
});

navigationRouter.post('/trips/:id/stops/:seq/:action', ensureSession, async (req, res) => {
  const seq = z.coerce.number().int().min(1).max(10).safeParse(req.params.seq);
  const action = z.enum(['done', 'skip']).safeParse(req.params.action);
  if (!seq.success || !action.success) throw new AppError(404, 'not_found', 'Not found.');
  res.json({
    navigation: await stopAction(req.currentSession!, tripId(req.params.id), seq.data, action.data),
  });
});
