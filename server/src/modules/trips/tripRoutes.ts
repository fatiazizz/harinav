import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { ensureSession } from '../../middleware/session.js';
import { confirmTrip, getTrip, listTrips } from './tripRepository.js';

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
