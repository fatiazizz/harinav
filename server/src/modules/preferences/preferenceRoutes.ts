import { Router } from 'express';
import { z } from 'zod';
import {
  isPreferenceKey,
  PREFERENCE_VALUES,
  type PreferenceKey,
} from '../../domain/preferences.js';
import { AppError } from '../../lib/errors.js';
import { requireUser } from '../auth/authRoutes.js';
import { getPrivacy } from '../auth/userRepository.js';
import {
  deletePreference,
  listPreferences,
  savePreference,
  setPreferenceActive,
} from './preferenceRepository.js';

const ActiveRequest = z.strictObject({ isActive: z.boolean() });

function keyFrom(param: unknown): PreferenceKey {
  if (typeof param !== 'string' || !isPreferenceKey(param)) {
    throw new AppError(404, 'unknown_preference', 'There is no such preference.');
  }
  return param;
}

/**
 * Long-term preferences (Capability D, FR-25 to FR-29). Signed-in users only;
 * guests get 401 and never have stored preferences (DEC-36).
 */
export const preferenceRouter = Router();
preferenceRouter.use('/account/preferences', requireUser);

preferenceRouter.get('/account/preferences', async (req, res) => {
  const userId = req.currentSession!.userId!;
  const privacy = await getPrivacy(userId);
  res.json({ enabled: privacy.savePreferences, preferences: await listPreferences(userId) });
});

// Save (create or change) one preference: only with the memory switch ON (DEC-34).
preferenceRouter.put('/account/preferences/:key', async (req, res) => {
  const userId = req.currentSession!.userId!;
  const key = keyFrom(req.params.key);
  const { value } = z.strictObject({ value: PREFERENCE_VALUES[key] }).parse(req.body);
  if (!(await getPrivacy(userId)).savePreferences) {
    throw new AppError(
      409,
      'preferences_off',
      'Remembering preferences is turned off. Turn it on in Privacy to save preferences.',
    );
  }
  res.json({ preference: await savePreference(userId, key, value) });
});

// Turn one preference on or off without losing its value.
preferenceRouter.patch('/account/preferences/:key', async (req, res) => {
  const userId = req.currentSession!.userId!;
  const key = keyFrom(req.params.key);
  const { isActive } = ActiveRequest.parse(req.body);
  const preference = await setPreferenceActive(userId, key, isActive);
  if (!preference) throw new AppError(404, 'not_found', 'This preference is not saved.');
  res.json({ preference });
});

// Hard delete (FR-29): always allowed, even with the memory switch OFF.
preferenceRouter.delete('/account/preferences/:key', async (req, res) => {
  const userId = req.currentSession!.userId!;
  if (!(await deletePreference(userId, keyFrom(req.params.key)))) {
    throw new AppError(404, 'not_found', 'This preference is not saved.');
  }
  res.status(204).end();
});
