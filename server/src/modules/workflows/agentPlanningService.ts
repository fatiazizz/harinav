import { faultFixture, getModelAdapter } from '../../agent/index.js';
import { finalisePlan, type AgentTripPlan, type AppliedPreference } from '../../agent/finalise.js';
import { PROMPT_VERSION, runPlanning, type RunInput } from '../../agent/orchestrator.js';
import type { SaveTripArgs } from '../../agent/schemas.js';
import { emptyState } from '../../agent/tools.js';
import { exactMatch, groundedIn } from '../../agent/placeMatch.js';
import { findAliases, type AliasPlace } from '../../agent/savedPlaceAliases.js';
import { listSavedPlaces } from '../places/savedPlaceRepository.js';
import { MIN_STOP_MINUTES } from '../../domain/feasibility.js';
import { wallClockAt } from '../../domain/timeZone.js';
import { getMapsProvider, mapsAllowanceLeft } from '../../integrations/maps/index.js';
import { formatClock, type TimeSpec } from '../../domain/deadline.js';
import { deadlineFromText } from '../../domain/deadlineText.js';
import { preferencesForPlanning } from '../preferences/preferenceRepository.js';
import { ProviderError, toAppError } from '../../integrations/maps/providerErrors.js';
import type { LatLng } from '../../integrations/maps/types.js';
import { logger } from '../../lib/logger.js';
import { AppError } from '../../lib/errors.js';
import type { CurrentSession } from '../../middleware/session.js';
import {
  claimAgentWorkflow,
  createAgentWorkflow,
  finishAgentWorkflow,
  getAgentWorkflow,
  insertEvalEvent,
  replaceAgentPlan,
  saveAgentProgress,
  type AgentExecution,
  type AgentWorkflowRow,
} from './workflowRepository.js';

export const MAX_CLARIFICATIONS = 3;
export const MAX_RETRIES = 2;

/** Runs in flight in this process, by workflow ID (also lets tests wait for them). */
const running = new Map<string, Promise<void>>();
/** One run at a time per session: sessionId → workflowId. Protects the shared quotas. */
const runningBySession = new Map<string, string>();

function assertIdle(session: CurrentSession): void {
  if (runningBySession.has(session.id)) {
    throw new AppError(
      409,
      'planning_in_progress',
      'A plan is already being prepared. Please wait.',
    );
  }
}

/** Tests: wait until the background run of a workflow has finished. */
export async function settled(id: string): Promise<void> {
  await running.get(id);
}

/**
 * Saved preferences for this planning request (Capability D): only for a
 * signed-in user with the memory switch ON, and only active ones (FR-26,
 * DEC-34). Guests never have any (DEC-36). Relevance is decided later by the
 * deterministic resolver.
 */
function loadSavedPreferences(session: CurrentSession): Promise<AppliedPreference[]> {
  return preferencesForPlanning(session.userId);
}

/** The user's saved places (registered users only; guests have none). */
async function savedPlacesFor(session: CurrentSession): Promise<AliasPlace[]> {
  if (!session.userId) return [];
  return (await listSavedPlaces(session.userId)).map((p) => ({
    kind: p.kind,
    label: p.label,
    placeId: p.placeId,
  }));
}

/** Fails early, before anything is stored, if the AI or maps are not configured. */
function providers() {
  return { model: getModelAdapter(), maps: getMapsProvider() };
}

/** Everything the user typed in this workflow; place labels must come from it (DEC-44). */
function userText(row: AgentWorkflowRow): string {
  return [row.input_text ?? '', ...row.clarifications.map((c) => c.answer)].join('\n');
}

function launch(
  session: CurrentSession,
  row: AgentWorkflowRow,
  mode: RunInput['mode'],
  currentLocation: LatLng | null,
): void {
  const run = execute(session, row, mode, currentLocation)
    .catch(async (err: unknown) => {
      // Unexpected error: the user's input and completed steps are kept (FR-24).
      logger.error({ err: err instanceof Error ? err.message : 'unknown' }, 'agent run crashed');
      await finishAgentWorkflow(row.id, {
        status: 'failed',
        execution: {
          ...row.execution_data,
          steps: row.execution_data.agent.steps,
          error: { code: 'internal_error', message: 'Something went wrong.', retryable: true },
        },
        plan: null,
        errorCode: 'internal_error',
      }).catch(() => undefined);
    })
    .finally(() => {
      running.delete(row.id);
      if (runningBySession.get(session.id) === row.id) runningBySession.delete(session.id);
    });
  running.set(row.id, run);
  runningBySession.set(session.id, row.id);
}

async function execute(
  session: CurrentSession,
  row: AgentWorkflowRow,
  mode: RunInput['mode'],
  currentLocation: LatLng | null,
): Promise<void> {
  const { model, maps } = providers();
  const exec = row.execution_data;
  const state = exec.agent;
  const faultsUsed = new Set(exec.faultsUsed);
  const fault = faultFixture();
  const shouldFail = fault
    ? (tool: string) => {
        if (tool !== fault.tool) return false;
        if (fault.mode === 'always') return true;
        if (faultsUsed.has(tool)) return false;
        faultsUsed.add(tool);
        return true;
      }
    : undefined;
  const snapshot = (): AgentExecution => ({
    ...exec,
    agent: state,
    steps: state.steps,
    faultsUsed: [...faultsUsed],
  });

  const outcome = await runPlanning({
    mode,
    userText: userText(row),
    timeZone: exec.timeZone,
    currentLocation,
    state,
    model,
    maps,
    savedPreferences: await loadSavedPreferences(session),
    // Explicit saved places, only when the request names one (E03). Separate from memory.
    ...(mode.kind === 'initial'
      ? { savedPlaces: findAliases(mode.text, await savedPlacesFor(session)) }
      : {}),
    onProgress: async (s) => {
      await saveAgentProgress(row.id, snapshot(), s.steps.at(-1)?.tool ?? null);
    },
    recordEvent: (e) => insertEvalEvent(row.id, PROMPT_VERSION, e),
    ...(shouldFail ? { shouldFail } : {}),
  });

  const execution = snapshot();
  if (outcome.status === 'awaiting_confirmation') {
    await finishAgentWorkflow(row.id, {
      status: 'awaiting_confirmation',
      execution: { ...execution, clarification: null, error: null },
      plan: outcome.plan,
      errorCode: null,
    });
  } else if (outcome.status === 'awaiting_clarification') {
    await finishAgentWorkflow(row.id, {
      status: 'awaiting_clarification',
      execution: {
        ...execution,
        clarification: { question: outcome.question, candidates: outcome.candidates },
        error: null,
      },
      plan: null,
      errorCode: null,
    });
  } else {
    await finishAgentWorkflow(row.id, {
      status: 'failed',
      execution: {
        ...execution,
        clarification: null,
        error: {
          code: outcome.code,
          message: outcome.message,
          retryable: outcome.retryable,
          ...(outcome.limit ? { limit: outcome.limit } : {}),
        },
      },
      plan: null,
      errorCode: outcome.code,
    });
  }
}

// ---------------------------------------------------------------- public operations

export async function startPlanning(
  session: CurrentSession,
  input: { text: string; timeZone: string; location: LatLng | null },
): Promise<string> {
  assertIdle(session);
  const { model } = providers();
  const row = await createAgentWorkflow(session, {
    text: input.text,
    model: model.model,
    promptVersion: PROMPT_VERSION,
    execution: {
      steps: [],
      agent: emptyState(),
      timeZone: input.timeZone,
      retries: 0,
      faultsUsed: [],
      clarification: null,
      error: null,
    },
  });
  launch(session, row, { kind: 'initial', text: input.text }, input.location);
  return row.id;
}

export async function answerClarification(
  session: CurrentSession,
  id: string,
  input: { answer: string | null; candidateRef: string | null; location: LatLng | null },
): Promise<void> {
  assertIdle(session);
  providers();
  const row = await mustGet(session, id);
  if (row.status !== 'awaiting_clarification' || !row.execution_data.clarification) {
    throw new AppError(
      409,
      'not_awaiting_clarification',
      'This plan is not waiting for an answer.',
    );
  }
  if (row.clarifications.length >= MAX_CLARIFICATIONS) {
    throw new AppError(
      409,
      'clarification_limit',
      'Too many questions for one plan. Please start again or plan the trip yourself.',
    );
  }
  const exec = row.execution_data;
  const question = exec.clarification!.question;
  if (input.candidateRef && !exec.agent.places.some((p) => p.ref === input.candidateRef)) {
    throw new AppError(422, 'invalid_candidate', 'That choice is not one of the options.');
  }
  // A tapped candidate is passed as its reference only: no Google text becomes "the user's words".
  const answerForModel = [
    input.candidateRef ? `I choose ${input.candidateRef}.` : '',
    input.answer ?? '',
  ]
    .join(' ')
    .trim();
  // A place the user picked is theirs: the backend may not swap it later (CP4-07).
  const agent = input.candidateRef
    ? {
        ...exec.agent,
        places: exec.agent.places.map((p) =>
          p.ref === input.candidateRef ? { ...p, chosenByUser: true } : p,
        ),
      }
    : exec.agent;
  const claimed = await claimAgentWorkflow(session, id, ['awaiting_clarification'], {
    execution: { ...exec, agent, clarification: null, error: null },
    clarification: { question, answer: input.answer ?? '', candidateRef: input.candidateRef },
  });
  if (!claimed) throw new AppError(409, 'not_awaiting_clarification', 'This plan has changed.');
  launch(session, claimed, { kind: 'clarify', question, answer: answerForModel }, input.location);
}

export async function retryPlanning(
  session: CurrentSession,
  id: string,
  input: { location: LatLng | null },
): Promise<void> {
  assertIdle(session);
  const row = await mustGet(session, id);
  const error = row.execution_data.error;
  if (row.status !== 'failed' || !error?.retryable) {
    throw new AppError(409, 'not_retryable', 'This plan cannot be retried.');
  }
  if (row.execution_data.retries >= MAX_RETRIES) {
    throw new AppError(
      409,
      'retry_limit',
      'This plan was already retried. Please plan it yourself.',
    );
  }
  providers();
  const claimed = await claimAgentWorkflow(session, id, ['failed'], {
    execution: { ...row.execution_data, retries: row.execution_data.retries + 1, error: null },
  });
  if (!claimed) throw new AppError(409, 'not_retryable', 'This plan has changed.');
  launch(session, claimed, { kind: 'retry' }, input.location);
}

export type Adjustment =
  | { action: 'skip_stop'; stopIndex: number }
  | { action: 'shorten_stops' }
  | { action: 'later_deadline' }
  | { action: 'remove_deadline' };

/**
 * The user's answer to a deadline conflict (FR-22): recomputed by the backend
 * from the stored proposal, without another model call. The deadline changes
 * only when the user picks an option that changes it.
 */
export async function adjustPlan(
  session: CurrentSession,
  id: string,
  adj: Adjustment,
): Promise<AgentTripPlan> {
  const row = await mustGet(session, id);
  const plan = row.plan_data as AgentTripPlan | null;
  if (row.status !== 'awaiting_confirmation' || !plan?.agent) {
    throw new AppError(409, 'not_adjustable', 'This plan cannot be changed now.');
  }
  const now = new Date();
  const tz = row.execution_data.timeZone;
  const p: SaveTripArgs = structuredClone(plan.agent.proposal);
  switch (adj.action) {
    case 'skip_stop':
      if (adj.stopIndex >= p.stops.length) {
        throw new AppError(422, 'invalid_stop', 'There is no such stop.');
      }
      p.stops.splice(adj.stopIndex, 1);
      break;
    case 'shorten_stops':
      if (p.stops.length === 0) throw new AppError(422, 'invalid_stop', 'There are no stops.');
      p.stops = p.stops.map((s) => ({ ...s, user_minutes: MIN_STOP_MINUTES }));
      break;
    case 'later_deadline': {
      const f = plan.agent.feasibility;
      const suggested =
        f.status === 'infeasible'
          ? f.alternatives.find((a) => a.kind === 'later_deadline')
          : undefined;
      if (!suggested || suggested.kind !== 'later_deadline') {
        throw new AppError(422, 'no_conflict', 'This plan has no deadline conflict.');
      }
      // Re-based on now, so a slow decision still gets a reachable time.
      const at = new Date(Math.max(Date.parse(suggested.suggested), Date.parse(plan.totals.eta)));
      const w = wallClockAt(at, tz);
      const today = wallClockAt(now, tz);
      const sameDay = w.year === today.year && w.month === today.month && w.day === today.day;
      const tomorrow = wallClockAt(new Date(now.getTime() + 24 * 3600_000), tz);
      const nextDay =
        w.year === tomorrow.year && w.month === tomorrow.month && w.day === tomorrow.day;
      const hhmm = `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`;
      // The new deadline is a clock time the user chose: it stays fixed from now on (DEC-45).
      p.deadline =
        sameDay || nextDay
          ? { kind: 'clock', time: hhmm, day: sameDay ? 'today' : 'tomorrow', minutes: null }
          : {
              kind: 'relative',
              minutes: Math.ceil((at.getTime() - now.getTime()) / 60000) + 5,
              time: null,
              day: null,
            };
      break;
    }
    case 'remove_deadline':
      p.deadline = null;
      break;
  }

  const origin = plan.points[0]!;
  const gps = origin.placeId === null ? origin.location : null;
  try {
    const result = await finalisePlan({
      proposal: p,
      state: row.execution_data.agent,
      userText: userText(row),
      currentLocation: gps,
      timeZone: tz,
      now,
      maps: getMapsProvider(),
      routeTimeoutMs: 5000,
      savedPreferences: await loadSavedPreferences(session),
    });
    if (result.kind === 'clarification') throw new AppError(422, 'adjust_failed', result.message);
    // Assumptions and notes from the original plan still apply.
    result.plan.agent.notes = [...new Set([...plan.agent.notes, ...result.plan.agent.notes])];
    if (!(await replaceAgentPlan(session, id, result.plan))) {
      throw new AppError(409, 'not_adjustable', 'This plan has changed.');
    }
    return result.plan;
  } catch (err) {
    if (err instanceof ProviderError) throw toAppError(err);
    throw err;
  }
}

async function mustGet(session: CurrentSession, id: string): Promise<AgentWorkflowRow> {
  const row = await getAgentWorkflow(session, id);
  if (!row || row.workflow_type !== 'trip_planning') {
    throw new AppError(404, 'not_found', 'Plan not found.');
  }
  return row;
}

// ---------------------------------------------------------------- view

/**
 * Pre-fills the manual planner with what the AI had already verified (DEC-21, FR-34):
 * start, destination, stops in order with their planned minutes, and route options.
 * Only Google place IDs and the user's own labels travel; no coordinates.
 */
/** The manual planner accepts 1–1440 minutes; anything else is left for the user to set. */
function manualDeadline(spec: TimeSpec | null): TimeSpec | null {
  if (!spec || spec.kind === 'clock') return spec;
  return spec.minutes >= 1 && spec.minutes <= 1440 ? spec : null;
}

function fallbackPrefill(row: AgentWorkflowRow) {
  const places = row.execution_data.agent.places;
  const plan = row.plan_data as AgentTripPlan | null;
  const pick = (ref: string, label: string) => {
    const p = places.find((x) => x.ref === ref);
    // The AI's labels are the user's own words (CP8-UAT-09); a saved place keeps its alias.
    const labelSource = p?.via === 'saved' ? ('alias' as const) : ('words' as const);
    return p
      ? { placeId: p.placeId, label, labelSource, displayName: p.name, secondaryText: p.address }
      : null;
  };
  if (plan?.agent) {
    const originRef = plan.agent.proposal.origin.ref;
    const originPlace =
      originRef === 'CURRENT_LOCATION' ? null : pick(originRef, plan.points[0]!.label);
    return {
      origin:
        originRef === 'CURRENT_LOCATION'
          ? { kind: 'current' as const }
          : originPlace
            ? { kind: 'place' as const, ...originPlace }
            : null,
      destination: pick(plan.agent.proposal.destination.ref, plan.points.at(-1)!.label),
      stops: plan.agent.proposal.stops.flatMap((s, i) => {
        const point = plan.points[i + 1]!;
        const picked = pick(s.ref, point.label);
        return picked
          ? [{ ...picked, category: s.category, minutes: point.durationMinutes ?? s.user_minutes }]
          : [];
      }),
      avoidTolls: plan.options.avoidTolls,
      avoidHighways: plan.options.avoidHighways,
      // R02: the deadline travels with the plan (same meaning in both planners, DEC-45).
      deadline: manualDeadline(plan.agent.deadline),
    };
  }
  // No proposal yet: keep the destination if exactly one named place was found for it.
  const named = places.filter((p) => p.via === 'geocode');
  const queries = [...new Set(named.map((p) => p.query))];
  const single = queries.length === 1 && named.length === 1 ? named[0]! : null;
  // Only a sure match travels: never a different place under the user's words (R11),
  // never a merely similar name, and never a place Google could not route to (CP8-UAT-04).
  const unroutable = row.execution_data.agent.unroutable ?? [];
  const only =
    single && unroutable.includes(single.ref)
      ? null
      : single &&
          !single.chosenByUser &&
          single.query &&
          exactMatch(single.query, single) &&
          groundedIn(single.query, userText(row))
        ? single
        : single?.chosenByUser
          ? single
          : null;
  return {
    origin: null,
    destination: only
      ? {
          placeId: only.placeId,
          label: (only.query ?? only.name).slice(0, 80),
          labelSource: 'words' as const,
          displayName: only.name,
          secondaryText: only.address,
        }
      : null,
    stops: [],
    avoidTolls: null,
    avoidHighways: null,
    // R02: no plan yet, so the deadline is read from the user's own words (or left empty).
    deadline: deadlineFromText(userText(row)),
  };
}

/**
 * Step failures the planner itself corrects in its next turn (a refused guess,
 * a call made too early, bad arguments, a search with no result). Shown muted,
 * not as errors, when the workflow did not fail.
 */
const CORRECTED_BY_PLANNER = new Set([
  'unknown_ref',
  'save_too_early',
  'invalid_arguments',
  'unknown_tool',
  'not_found',
  'invalid_request',
  'no_current_location',
  'place_is_destination',
]);

export async function getWorkflowView(session: CurrentSession, id: string) {
  let row = await mustGet(session, id);
  if (row.status === 'processing' && !running.has(id)) {
    // The server restarted during the run: nothing is running any more.
    await finishAgentWorkflow(id, {
      status: 'failed',
      execution: {
        ...row.execution_data,
        error: {
          code: 'interrupted',
          message: 'Planning was interrupted. You can retry from where it stopped.',
          retryable: true,
        },
      },
      plan: null,
      errorCode: 'interrupted',
    });
    row = await mustGet(session, id);
  }
  const exec = row.execution_data;
  const status = row.status;
  // The manual planner needs place suggestions and routes; offer it only if both are available.
  const offerManual =
    status === 'failed' ||
    status === 'awaiting_clarification' ||
    status === 'awaiting_confirmation';
  const manualAvailable = offerManual
    ? await mapsAllowanceLeft(['places_autocomplete', 'routes_compute'])
    : false;
  let error = status === 'failed' ? exec.error : null;
  if (error?.code === 'daily_limit') {
    const now = new Date();
    const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    error = {
      ...error,
      message:
        `${error.message} It resets at ${formatClock(reset, exec.timeZone)} your time; AI planning ` +
        'cannot continue until then.' +
        (manualAvailable
          ? ' You can still plan this trip yourself with “Plan it myself”.'
          : ' Planning by hand also needs map services that have reached today’s limit, so please try again after the reset.'),
    };
  }
  return {
    id: row.id,
    status,
    request: row.input_text,
    steps: exec.steps.map((s) => ({
      n: s.n,
      tool: s.tool,
      status: s.status,
      summary: s.summary,
      ...(s.ms !== undefined ? { ms: s.ms } : {}),
      ...(s.reused ? { reused: true } : {}),
      ...(s.error ? { error: s.error } : {}),
      ...(s.status === 'failed' && s.error && CORRECTED_BY_PLANNER.has(s.error)
        ? { recovered: true }
        : {}),
    })),
    plan: status === 'awaiting_confirmation' || status === 'completed' ? row.plan_data : null,
    clarification: status === 'awaiting_clarification' ? exec.clarification : null,
    error,
    manualAvailable,
    fallback: offerManual ? fallbackPrefill(row) : null,
    canRetry: status === 'failed' && !!exec.error?.retryable && exec.retries < MAX_RETRIES,
    canClarify:
      status === 'awaiting_clarification' && row.clarifications.length < MAX_CLARIFICATIONS,
    timing: { turns: exec.agent.turns, aiMs: exec.agent.aiMs },
    model: row.model,
  };
}
export type WorkflowView = Awaited<ReturnType<typeof getWorkflowView>>;
