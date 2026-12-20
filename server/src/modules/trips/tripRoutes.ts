import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { ensureSession } from '../../middleware/session.js';
import {
  confirmTrip,
  deleteAllTrips,
  deleteTrip,
  getTrip,
  listTrips,
  transitionTrip,
  type TripAction,
} from './tripRepository.js';

const ConfirmRequest = z.strictObject({ workflowId: z.uuid() });

export const tripRouter = Router();

// Confirm a proposed plan: the only way a trip is created (FR-17, DEC-22).
tripRouter.post('/trips', ensureSession, async (req, res) => {
  const { workflowId } = ConfirmRequest.parse(req.body);
  const { trip, created } = await confirmTrip(req.currentSession!, workflowId);
  res.status(created ? 201 : 200).json({ trip });
});

tripRouter.get('/trips', ensureSession, async (req, res) => {
  res.json({ trips: await listTrips(req.currentSession!) });
});

// Other people's trips and malformed IDs both look like "not found".
tripRouter.get('/trips/:id', ensureSession, async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  const trip = id.success ? await getTrip(req.currentSession!, id.data) : null;
  if (!trip) throw new AppError(404, 'not_found', 'Trip not found.');
  res.json({ trip });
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
