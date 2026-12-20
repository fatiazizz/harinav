import { Router } from 'express';
import { z } from 'zod';
import { getMapsProvider } from '../../integrations/maps/index.js';
import { ProviderError, toAppError } from '../../integrations/maps/providerErrors.js';
import { ensureSession } from '../../middleware/session.js';
import type { RateLimiters } from '../../middleware/rateLimits.js';
import { saveManualPlanWorkflow } from '../workflows/workflowRepository.js';
import { buildManualPlan, LatSchema, LngSchema, ManualPlanRequest } from './manualPlanning.js';

const AutocompleteQuery = z
  .object({
    q: z.string().trim().min(2).max(120),
    sessionToken: z.uuid().optional(),
    lat: z.coerce.number().pipe(LatSchema).optional(),
    lng: z.coerce.number().pipe(LngSchema).optional(),
  })
  .refine((v) => (v.lat === undefined) === (v.lng === undefined), 'lat and lng go together');

/** About 1 km precision is plenty to rank suggestions and reveals less about the user. */
const coarse = (n: number) => Math.round(n * 100) / 100;

export function planningRouter(limits: RateLimiters): Router {
  const router = Router();

  // Place suggestions for the manual planner, proxied so the server key stays private.
  router.get('/places/autocomplete', ensureSession, ...limits.autocomplete, async (req, res) => {
    const q = AutocompleteQuery.parse(req.query);
    try {
      const suggestions = await getMapsProvider().autocomplete(
        {
          text: q.q,
          ...(q.sessionToken ? { sessionToken: q.sessionToken } : {}),
          ...(q.lat !== undefined && q.lng !== undefined
            ? { bias: { lat: coarse(q.lat), lng: coarse(q.lng) } }
            : {}),
        },
        { timeoutMs: 4000 },
      );
      res.json({ suggestions });
    } catch (err) {
      if (err instanceof ProviderError) throw toAppError(err);
      throw err;
    }
  });

  // Manual planner (also the fallback when AI planning fails, DEC-21): computes the
  // route and totals, stores the plan, and waits for the user to confirm it.
  router.post('/trips/plan/manual', ensureSession, ...limits.routePlan, async (req, res) => {
    const input = ManualPlanRequest.parse(req.body);
    const plan = await buildManualPlan(input, getMapsProvider());
    const workflowId = await saveManualPlanWorkflow(req.currentSession!, plan);
    res.status(201).json({ workflowId, status: 'awaiting_confirmation', plan });
  });

  return router;
}
