import { Router } from 'express';
import { z } from 'zod';
import { isValidTimeZone } from '../../domain/timeZone.js';
import { AppError } from '../../lib/errors.js';
import type { RateLimiters } from '../../middleware/rateLimits.js';
import { ensureSession } from '../../middleware/session.js';
import { LatSchema, LngSchema } from '../planning/manualPlanning.js';
import {
  adjustPlan,
  answerClarification,
  getWorkflowView,
  retryPlanning,
  startPlanning,
} from './agentPlanningService.js';

/**
 * The browser's GPS position, sent with each call that may need it. It is
 * used for Google requests and never shown to the model or kept in the
 * agent's state (only the origin of a finished plan holds it, as with the
 * manual planner).
 */
const Location = z.strictObject({ lat: LatSchema, lng: LngSchema }).nullable().default(null);

const PlanRequest = z.strictObject({
  text: z
    .string()
    .trim()
    .min(3, 'Please describe the trip.')
    .max(1000, 'Please keep the request under 1,000 characters.'),
  timeZone: z.string().max(64).refine(isValidTimeZone, 'Unknown time zone'),
  location: Location,
});

const ClarifyRequest = z
  .strictObject({
    answer: z.string().trim().max(300).nullable().default(null),
    candidateRef: z
      .string()
      .regex(/^place:[0-9]{1,3}$/)
      .nullable()
      .default(null),
    location: Location,
  })
  .refine(
    (v) => (v.answer && v.answer.length > 0) || v.candidateRef,
    'Give an answer or a choice.',
  );

const RetryRequest = z.strictObject({ location: Location });

const AdjustRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('skip_stop'), stopIndex: z.number().int().min(0).max(4) }),
  z.strictObject({ action: z.literal('shorten_stops') }),
  z.strictObject({ action: z.literal('later_deadline') }),
  z.strictObject({ action: z.literal('remove_deadline') }),
]);

const workflowId = (raw: unknown) => {
  const id = z.uuid().safeParse(raw);
  if (!id.success) throw new AppError(404, 'not_found', 'Plan not found.');
  return id.data;
};

export function workflowRouter(limits: RateLimiters): Router {
  const router = Router();

  // AI planning (Capability A): starts a bounded agent run and returns at once.
  // The browser follows progress with GET /workflows/:id.
  router.post('/trips/plan', ensureSession, ...limits.aiPlan, async (req, res) => {
    const input = PlanRequest.parse(req.body);
    const id = await startPlanning(req.currentSession!, input);
    res.status(202).json({ workflowId: id, status: 'processing' });
  });

  router.get('/workflows/:id', ensureSession, async (req, res) => {
    const view = await getWorkflowView(req.currentSession!, workflowId(req.params.id));
    res.json({ workflow: view });
  });

  router.post('/workflows/:id/clarify', ensureSession, ...limits.aiPlan, async (req, res) => {
    const id = workflowId(req.params.id);
    const input = ClarifyRequest.parse(req.body);
    await answerClarification(req.currentSession!, id, input);
    res.status(202).json({ workflowId: id, status: 'processing' });
  });

  router.post('/workflows/:id/retry', ensureSession, ...limits.aiPlan, async (req, res) => {
    const id = workflowId(req.params.id);
    const input = RetryRequest.parse(req.body ?? {});
    await retryPlanning(req.currentSession!, id, input);
    res.status(202).json({ workflowId: id, status: 'processing' });
  });

  // The user's choice for a deadline conflict: recomputed without the model (FR-22).
  router.post('/workflows/:id/adjust', ensureSession, ...limits.routePlan, async (req, res) => {
    const id = workflowId(req.params.id);
    const adj = AdjustRequest.parse(req.body);
    const plan = await adjustPlan(req.currentSession!, id, adj);
    res.json({ workflowId: id, status: 'awaiting_confirmation', plan });
  });

  return router;
}
