import type { AgentPlanDetails } from '../../agent/finalise.js';
import { resolveTime } from '../../domain/deadline.js';
import { checkFeasibility } from '../../domain/feasibility.js';
import { computeTotals } from '../../domain/tripTotals.js';
import { pool } from '../../db/pool.js';
import { AppError } from '../../lib/errors.js';
import type { CurrentSession } from '../../middleware/session.js';
import { replaceAgentPlan } from '../workflows/workflowRepository.js';
import type { TripPlan } from './planTypes.js';

type Plan = TripPlan & { agent?: AgentPlanDetails };

/**
 * The user picks one of the routes Google returned for a direct trip (E02). No new
 * Google call: distance, driving time, ETA and the deadline check are recomputed by
 * the backend from the stored option, in either planner. Only before confirmation.
 */
export async function selectRoute(
  session: CurrentSession,
  workflowId: string,
  index: number,
  timeZone: string,
  now = new Date(),
): Promise<Plan> {
  const { rows } = await pool.query<{ plan_data: Plan | null; status: string }>(
    `SELECT plan_data, status FROM workflow_states
      WHERE id = $1 AND (session_id = $2 OR user_id = $3)`,
    [workflowId, session.id, session.userId],
  );
  const row = rows[0];
  if (!row) throw new AppError(404, 'not_found', 'Plan not found.');
  const plan = row.plan_data;
  const option = plan?.routeOptions?.[index];
  if (row.status !== 'awaiting_confirmation' || !plan || !option) {
    throw new AppError(409, 'route_not_selectable', 'This route cannot be chosen now.');
  }
  const legs = [{ distanceMeters: option.distanceMeters, durationSeconds: option.durationSeconds }];
  const totals = computeTotals({ legs, stopMinutes: [], departureTime: now });
  const next: Plan = {
    ...plan,
    encodedPolyline: option.encodedPolyline,
    legs,
    totals,
    computedAt: now.toISOString(),
    selectedRoute: index,
  };
  // Same deadline semantics as everywhere else (DEC-45): a clock time stays fixed; a
  // relative window or trip-length limit is counted from now, before departure.
  const spec = plan.agent?.deadline ?? plan.deadline ?? null;
  if (spec) {
    const at = resolveTime(spec, now, timeZone, now);
    if (at.ok) {
      const feasibility = checkFeasibility({
        eta: new Date(totals.eta),
        deadline: at.at,
        stops: [],
      });
      if (next.agent) next.agent = { ...next.agent, feasibility };
      else next.feasibility = feasibility;
    }
  }
  if (!(await replaceAgentPlan(session, workflowId, next))) {
    throw new AppError(409, 'route_not_selectable', 'This plan has changed.');
  }
  return next;
}
