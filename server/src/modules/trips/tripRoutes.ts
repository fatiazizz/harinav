import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { ensureSession } from '../../middleware/session.js';
import {
  confirmTrip,
  deleteAllTrips,
  deleteTrip,
  getTripForDisplay,
  listTrips,
  renameTrip,
  replanDraft,
  TRIP_NAME_MAX,
  transitionTrip,
  type TripAction,
} from './tripRepository.js';

/** A user-authored trip name (E04): one line of plain text, 1–60 characters. */
export const TripName = z
  .string()
  .trim()
  .min(1, 'A name needs at least one character.')
  .max(TRIP_NAME_MAX, `A name can have at most ${TRIP_NAME_MAX} characters.`)
  .regex(/^[^\p{Cc}\p{Cf}<>]*$/u, 'A name cannot contain control characters or < >.');

const ConfirmRequest = z.strictObject({ workflowId: z.uuid(), name: TripName.nullish() });

export const tripRouter = Router();

// "Save trip for later" (R09): the user explicitly keeps a confirmed plan as a reusable
// saved plan. Starting navigation is a separate action (POST /trips/navigate).
tripRouter.post('/trips', ensureSession, async (req, res) => {
  const { workflowId, name } = ConfirmRequest.parse(req.body);
  const { trip, created } = await confirmTrip(req.currentSession!, workflowId, {
    save: true,
    name: name ?? null,
  });
  res.status(created ? 201 : 200).json({ trip });
});

tripRouter.get('/trips', ensureSession, async (req, res) => {
  res.json({ trips: await listTrips(req.currentSession!) });
});

// Other people's trips and malformed IDs both look like "not found".
tripRouter.get('/trips/:id', ensureSession, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  const trip = id.success ? await getTripForDisplay(req.currentSession!, id.data) : null;
  if (!trip) throw new AppError(404, 'not_found', 'Trip not found.');
  res.json({ trip });
});

// Rename, or clear the name with null (E04). Local only: no external service is called.
tripRouter.patch('/trips/:id', ensureSession, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  const { customName } = z.strictObject({ customName: TripName.nullable() }).parse(req.body);
  const trip = id.success ? await renameTrip(req.currentSession!, id.data, customName) : null;
  if (!trip) throw new AppError(404, 'not_found', 'Trip not found.');
  res.json({ trip });
});

// "Plan this trip again" (E01): an editable draft for the manual planner. Read only.
tripRouter.get('/trips/:id/replan', ensureSession, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  const draft = id.success ? await replanDraft(req.currentSession!, id.data) : null;
  if (!draft) throw new AppError(404, 'not_found', 'Trip not found.');
  res.json({ draft });
});

// Hard delete one trip (FR-15). Someone else's trip looks like "not found".
tripRouter.delete('/trips/:id', ensureSession, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success || !(await deleteTrip(req.currentSession!, id.data))) {
    throw new AppError(404, 'not_found', 'Trip not found.');
  }
  res.status(204).end();
});

// Delete all of the caller's trips in one explicit action; `?all=true` is required.
tripRouter.delete('/trips', ensureSession, async (req, res) => {
  if (req.query.all !== 'true') {
    throw new AppError(400, 'confirmation_required', 'Add ?all=true to delete all your trips.');
  }
  res.json({ deleted: await deleteAllTrips(req.currentSession!) });
});

// Trip lifecycle (FR-13). "start" is live navigation (navigationRoutes.ts).
for (const action of ['complete', 'cancel'] as TripAction[]) {
  tripRouter.post(`/trips/:id/${action}`, ensureSession, async (req, res) => {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) throw new AppError(404, 'not_found', 'Trip not found.');
    res.json(await transitionTrip(req.currentSession!, id.data, action));
  });
}
