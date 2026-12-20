import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors.js';
import { requireUser } from '../auth/authRoutes.js';
import { PlaceIdSchema } from '../planning/manualPlanning.js';
import {
  createSavedPlace,
  deleteSavedPlace,
  listSavedPlaces,
  updateSavedPlace,
} from './savedPlaceRepository.js';

/** A user-authored favourite name: plain single-line text, 1–40 characters. */
const Label = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\p{Cc}\p{Cf}<>]*$/u, 'A name cannot contain control characters or < >.')
  .refine((l) => !/^(home|work)$/i.test(l), 'Use the Home or Work slot for these.');

const Create = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['home', 'work']), placeId: PlaceIdSchema }),
  z.strictObject({ kind: z.literal('favorite'), label: Label, placeId: PlaceIdSchema }),
]);
const Update = z
  .strictObject({ label: Label.optional(), placeId: PlaceIdSchema.optional() })
  .refine((u) => u.label !== undefined || u.placeId !== undefined, 'Nothing to change.');

const idFrom = (raw: unknown) => {
  const id = z.uuid().safeParse(raw);
  if (!id.success) throw new AppError(404, 'not_found', 'Saved place not found.');
  return id.data;
};

/**
 * Saved places (E03). Signed-in users only; guests get 401 and never store places.
 * Independent of trip history and of the memory switch: they are explicit user data,
 * used only when the user picks or names one, never for automatic personalisation.
 */
export const savedPlaceRouter = Router();
savedPlaceRouter.use('/account/places', requireUser);

savedPlaceRouter.get('/account/places', async (req, res) => {
  res.json({ places: await listSavedPlaces(req.currentSession!.userId!) });
});

savedPlaceRouter.post('/account/places', async (req, res) => {
  const input = Create.parse(req.body);
  res.status(201).json({ place: await createSavedPlace(req.currentSession!.userId!, input) });
});

savedPlaceRouter.patch('/account/places/:id', async (req, res) => {
  const input = Update.parse(req.body);
  const place = await updateSavedPlace(req.currentSession!.userId!, idFrom(req.params.id), input);
  if (!place) throw new AppError(404, 'not_found', 'Saved place not found.');
  res.json({ place });
});

savedPlaceRouter.delete('/account/places/:id', async (req, res) => {
  if (!(await deleteSavedPlace(req.currentSession!.userId!, idFrom(req.params.id)))) {
    throw new AppError(404, 'not_found', 'Saved place not found.');
  }
  res.status(204).end();
});
