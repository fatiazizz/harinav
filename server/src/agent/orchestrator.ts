import { ProviderError } from '../integrations/maps/providerErrors.js';
import type { LatLng, MapsProvider } from '../integrations/maps/types.js';
import { BudgetExhausted, PlanningBudget } from './budget.js';
import { finalisePlan, type AgentTripPlan, type AppliedPreference } from './finalise.js';
import type { ModelAdapter, ModelMessage, ModelToolCall, ModelUsage } from './modelAdapter.js';
import { estimateCostUsd } from './pricing.js';
import { PROMPT_VERSION, SYSTEM_PROMPT, userRequestBlock } from './prompts/tripPlanner.v6.js';
import {
  FINAL_ANSWER_JSON,
  FinalAnswerSchema,
  TOOL_NAMES,
  TOOL_SPECS,
  ToolArgs,
  type SaveTripArgs,
  type ToolName,
} from './schemas.js';
import { type AliasPlace, type AliasResult } from './savedPlaceAliases.js';
import {
  registerPlace,
  runTool,
  ToolUsageError,
  type AgentState,
  type PlaceEntry,
  type StepRecord,
} from './tools.js';
import { enforceFuelStop, looksLikeDrivingRequest } from './fuelWords.js';
import { placeOnlyRequest } from './requestShape.js';
import {
  checkChoice,
  exactMatch,
  groundedIn,
  isKindOnly,
  matchStrength,
  mentionedIn,
  words,
} from './placeMatch.js';
import { haversineMeters } from '../domain/geo.js';

export const MAX_TURNS = 6;

/** A place only similar to the user's words this far away is confirmed first (CP8-UAT-04). */
export const FAR_SIMILAR_M = 200_000;

/**
 * Marks messages written by HariNav's own code. User text only ever appears
 * escaped inside the untrusted blocks, so it cannot start a message this way.
 */
export const BACKEND_PREFIX = 'HARINAV BACKEND:';

/** The conversation so far, kept with the workflow so a retry can resume it. */
export interface Transcript {
  messages: ModelMessage[];
  /** Tool calls from the last model turn that have not been answered yet. */
  pending: ModelToolCall[];
}

export interface EvalEvent {
  type: 'llm_call' | 'tool_call' | 'workflow_outcome';
  model?: string;
  tool?: string;
  success: boolean;
  errorCode?: string;
  latencyMs?: number;
  usage?: ModelUsage;
  costUsd?: number;
}

export interface RunInput {
  mode:
    | { kind: 'initial'; text: string }
    | { kind: 'clarify'; question: string; answer: string }
    | { kind: 'retry' };
  /** All user text of this workflow (request + answers), for label checks. */
  userText: string;
  timeZone: string;
  currentLocation: LatLng | null;
  state: AgentState & { transcript?: Transcript };
  model: ModelAdapter;
  maps: MapsProvider;
  savedPreferences?: AppliedPreference[];
  /** Saved places the request names explicitly (E03), found by fixed backend rules. */
  savedPlaces?: AliasResult;
  budget?: PlanningBudget;
  now?: () => Date;
  onProgress?: (state: AgentState & { transcript: Transcript }) => Promise<void>;
  recordEvent?: (e: EvalEvent) => Promise<void>;
  shouldFail?: (tool: string) => boolean;
}

export type RunOutcome =
  | { status: 'awaiting_confirmation'; plan: AgentTripPlan }
  | {
      status: 'awaiting_clarification';
      question: string;
      candidates: { ref: string; placeId: string; name: string; address: string }[];
    }
  | {
      status: 'failed';
      code: string;
      message: string;
      retryable: boolean;
      /** For `daily_limit`: which of HariNav's own daily caps was reached. */
      limit?: { service: 'google_maps' | 'openai'; sku: string };
    };

const FAIL_MESSAGES: Record<string, string> = {
  budget_exhausted:
    'Planning took too long, so it was stopped. You can try again or plan the trip yourself.',
  turn_limit: 'The assistant could not finish the plan in the allowed number of steps.',
  provider_unavailable: 'A map or AI service did not respond. You can retry from where it stopped.',
  provider_busy:
    'The map or AI service is limiting requests for a moment. Please wait a minute, then retry.',
  provider_configuration: 'The AI or map service is not set up correctly on the server.',
  invalid_model_output:
    'The assistant gave an answer that could not be checked, so it was not used.',
  model_refused: 'The assistant could not help with this request.',
};

/** Plain words for steps the backend refused so the assistant could correct itself. */
/** Dependency order for the calls of one turn. */
const CALL_ORDER: Record<string, number> = {
  geocode_place: 0,
  compute_route: 1,
  search_nearby_places: 2,
  estimate_stop_duration: 3,
};

const USAGE_SUMMARIES: Record<string, string> = {
  unknown_ref: 'Held back until an earlier step finished (corrected automatically)',
  no_current_location: 'Skipped: your current location is not available',
};

/** What reached its daily cap, in plain words (the reset time is added when shown). */
const DAILY_LIMIT_MESSAGES: Record<string, string> = {
  places_text_search: "HariNav has reached today's limit for place searches.",
  routes_compute: "HariNav has reached today's limit for route calculations.",
  openai_requests: "HariNav has reached today's limit for AI planning requests.",
  default: "HariNav has reached one of today's usage limits.",
};

const fail = (
  code: string,
  retryable: boolean,
  message?: string,
): Extract<RunOutcome, { status: 'failed' }> => ({
  status: 'failed',
  code,
  message: message ?? FAIL_MESSAGES[code] ?? 'Planning failed.',
  retryable,
});

const localTimeString = (now: Date, tz: string) =>
  now.toLocaleString('en-US', {
    timeZone: tz,
    weekday: 'long',
    hour: 'numeric',
    minute: '2-digit',
  });

/**
 * The bounded agent loop (FR-17, DEC-19, DEC-20). The model proposes; the
 * backend validates, executes allowlisted tools, and computes the plan.
 */
export async function runPlanning(input: RunInput): Promise<RunOutcome> {
  const budget = input.budget ?? new PlanningBudget();
  const now = input.now ?? (() => new Date());
  const state = input.state;
  const transcript: Transcript = state.transcript ?? { messages: [], pending: [] };
  state.transcript = transcript;
  const record = async (e: EvalEvent) => input.recordEvent?.(e).catch(() => undefined);
  const save = async () => input.onProgress?.({ ...state, transcript });
  const started = performance.now();
  let proposed: SaveTripArgs | null = null;

  const finish = async (outcome: RunOutcome) => {
    await save();
    await record({
      type: 'workflow_outcome',
      success: outcome.status !== 'failed',
      ...(outcome.status === 'failed' ? { errorCode: outcome.code } : {}),
      latencyMs: Math.round(performance.now() - started),
      model: input.model.model,
    });
    return outcome;
  };

  // ---------------------------------------------------------------- context
  let savedQuestion: { question: string; candidates: PlaceEntry[] } | null = null;
  if (input.mode.kind === 'initial') {
    state.placeOnly = placeOnlyRequest(input.mode.text);
    const aliases = input.savedPlaces;
    const savedRefs: { ref: string; label: string }[] = [];
    // A saved place gets a ref like any verified place; the model sees only its label.
    const registerSaved = async (p: AliasPlace) => {
      try {
        const location = await input.maps.placeArea(
          { placeId: p.placeId },
          { timeoutMs: budget.providerTimeoutMs() },
        );
        return registerPlace(state, {
          placeId: p.placeId,
          name: p.label,
          address: '',
          location,
          types: [],
          via: 'saved',
          chosenByUser: true,
        });
      } catch {
        return null;
      }
    };
    for (const p of aliases?.named ?? []) {
      const entry = await registerSaved(p);
      if (entry) savedRefs.push({ ref: entry.ref, label: p.label });
    }
    if (aliases?.ambiguous) {
      const entries = (await Promise.all(aliases.ambiguous.map(registerSaved))).filter(
        (e): e is PlaceEntry => e !== null,
      );
      if (entries.length > 1) {
        savedQuestion = {
          question: 'Which of your saved places do you mean?',
          candidates: entries,
        };
      }
    } else if (aliases && aliases.missing.length > 0) {
      const what = aliases.missing.map((k) => (k === 'home' ? 'Home' : 'Work')).join(' or ');
      savedQuestion = {
        question:
          `You have not saved a ${what} place, so I don't know where that is. ` +
          'Please type the address or place name.',
        candidates: [],
      };
    }
    transcript.messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      {
        role: 'user',
        content: userRequestBlock({
          text: input.mode.text,
          originAvailable: input.currentLocation !== null,
          localTime: localTimeString(now(), input.timeZone),
          clarifications: [],
          savedFuelType: savedFuelType(input.savedPreferences),
          savedPlaces: savedRefs,
          placeOnly: state.placeOnly,
        }),
      },
    ];
    transcript.pending = [];
  } else if (input.mode.kind === 'clarify') {
    // The places offered in the question have now been answered about by the user.
    state.answeredRefs = [...(state.answeredRefs ?? []), ...(state.offeredRefs ?? [])];
    state.offeredRefs = [];
    // Unanswered calls from the clarification turn are closed first.
    for (const c of transcript.pending) {
      transcript.messages.push({ role: 'tool', tool_call_id: c.id, content: '{"skipped":true}' });
    }
    transcript.pending = [];
    transcript.messages.push({
      role: 'user',
      content: userRequestBlock({
        text: '(see the original request above)',
        originAvailable: input.currentLocation !== null,
        localTime: localTimeString(now(), input.timeZone),
        clarifications: [{ question: input.mode.question, answer: input.mode.answer }],
        savedFuelType: savedFuelType(input.savedPreferences),
      }),
    });
  }

  const ctx = {
    maps: input.maps,
    budget,
    currentLocation: input.currentLocation,
    state,
    ...(input.shouldFail ? { shouldFail: input.shouldFail } : {}),
  };

  // ---------------------------------------------------------------- tool execution
  /** Runs the pending calls. Returns an outcome if the workflow must stop. */
  /** Refs the model has seen: a call may only use refs returned before its turn. */
  let seenRefs = new Set<string>();
  let sameTurnRefs = new Set<string>();
  const knownRefs = () =>
    new Set([...state.places.map((p) => p.ref), ...state.routes.map((r) => r.ref)]);

  const executePending = async (): Promise<RunOutcome | null> => {
    seenRefs = knownRefs();
    sameTurnRefs = new Set();
    const calls = [...transcript.pending];
    const saveCalls = calls.filter((c) => c.function.name === 'save_trip');
    // Run in dependency order (places, then routes, then searches along them), so a
    // call is not refused just because the model listed it before its input.
    const others = calls
      .filter((c) => c.function.name !== 'save_trip')
      .map((c, i) => ({ c, i, rank: CALL_ORDER[c.function.name] ?? 9 }))
      .sort((a, b) => a.rank - b.rank || a.i - b.i)
      .map((x) => x.c);
    for (const call of others) {
      const before = knownRefs();
      const outcome = await executeCall(call);
      if (outcome) return outcome;
      // A ref made earlier in this turn may be used only when there was no choice to
      // make: a call that produced exactly one place, or one route.
      const created = [...knownRefs()].filter((r) => !before.has(r));
      for (const kind of ['place:', 'route:']) {
        const made = created.filter((r) => r.startsWith(kind));
        if (made.length === 1) sameTurnRefs.add(made[0]!);
      }
    }
    // A plan may only use places the model has already seen: save_trip sent together
    // with searches would pick refs blindly, so it is refused and must come next turn.
    if (others.length > 0) {
      for (const call of saveCalls) {
        const s = step('save_trip');
        s.status = 'failed';
        s.error = 'save_too_early';
        s.summary = 'Refused: the plan came before the search results';
        answer(call, {
          error: 'save_too_early',
          message: 'Read the tool results first, then call save_trip alone in your next turn.',
        });
      }
      return null;
    }
    // Extra proposals are answered first, so none is left open if the first one ends the run.
    for (const extra of saveCalls.slice(1)) {
      answer(extra, { error: 'duplicate_save_trip', message: 'Only one plan can be proposed.' });
    }
    if (saveCalls[0]) return await executeSave(saveCalls[0]);
    return null;
  };

  const answer = (call: ModelToolCall, content: unknown) => {
    transcript.messages.push({
      role: 'tool',
      tool_call_id: call.id,
      content: JSON.stringify(content),
    });
    transcript.pending = transcript.pending.filter((c) => c.id !== call.id);
  };

  const step = (tool: string): StepRecord => {
    const s: StepRecord = { n: state.steps.length + 1, tool, status: 'in_progress', summary: '' };
    state.steps.push(s);
    return s;
  };

  /** Validates arguments; returns parsed args or answers the call with an error. */
  const validate = (call: ModelToolCall): { name: ToolName; args: unknown } | null => {
    const name = call.function.name as ToolName;
    if (!TOOL_NAMES.includes(name)) {
      const s = step(call.function.name.slice(0, 40));
      s.status = 'failed';
      s.error = 'unknown_tool';
      s.summary = 'Refused: not an allowed tool';
      answer(call, { error: 'unknown_tool', allowed: TOOL_NAMES });
      void record({
        type: 'tool_call',
        tool: 'unknown',
        success: false,
        errorCode: 'unknown_tool',
      });
      return null;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(call.function.arguments);
    } catch {
      raw = undefined;
    }
    const parsed = ToolArgs[name].safeParse(raw);
    if (!parsed.success) {
      const s = step(name);
      s.status = 'failed';
      s.error = 'invalid_arguments';
      s.summary = 'Refused: invalid arguments';
      answer(call, {
        error: 'invalid_arguments',
        issues: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      void record({
        type: 'tool_call',
        tool: name,
        success: false,
        errorCode: 'invalid_arguments',
      });
      return null;
    }
    return { name, args: parsed.data };
  };

  const providerFailure = (err: ProviderError): RunOutcome => {
    if (err.kind === 'quota') {
      const sku = err.dailyCapSku;
      // HariNav's own daily cap: stays until the reset, so retrying now cannot help.
      if (sku) {
        return {
          ...fail('daily_limit', false, DAILY_LIMIT_MESSAGES[sku] ?? DAILY_LIMIT_MESSAGES.default),
          limit: { service: err.provider, sku },
        };
      }
      // The provider itself is throttling: usually over within a minute.
      return fail('provider_busy', true);
    }
    return err.kind === 'configuration'
      ? fail('provider_configuration', false)
      : fail('provider_unavailable', true);
  };
  /** Step wording that matches what the user can actually do next. */
  const failedSummary = (err: unknown) =>
    err instanceof ProviderError && err.dailyCapSku
      ? "Stopped: today's limit reached"
      : err instanceof ProviderError && (err.kind === 'configuration' || err.kind === 'quota')
        ? 'Failed'
        : 'Failed: can be retried';

  /** Refuses a call that uses a ref returned in the same turn (a guess, not a choice). */
  const usesUnseenRef = (call: ModelToolCall): boolean => {
    const refs = call.function.arguments.match(/\b(?:place|route):\d{1,3}\b/g) ?? [];
    const unseen = refs.find((r) => !seenRefs.has(r) && !sameTurnRefs.has(r));
    if (!unseen) return false;
    const s = step(call.function.name);
    s.status = 'failed';
    s.error = 'unknown_ref';
    s.summary = USAGE_SUMMARIES.unknown_ref!;
    answer(call, {
      error: 'unknown_ref',
      message:
        `${unseen} has not been returned yet, so this call was not run. Never guess refs. ` +
        'Next: compute_route with stops [] to get a route ref, then search_nearby_places ' +
        'along that route for each generic stop, then save_trip with the refs it returned.',
    });
    return true;
  };

  const executeCall = async (call: ModelToolCall): Promise<RunOutcome | null> => {
    const v = validate(call);
    if (!v) return null;
    if (usesUnseenRef(call)) return null;
    const name = v.name as Exclude<ToolName, 'save_trip'>;
    // R03: an explicit "gas" or "charge" in the user's words decides the kind of fuel
    // stop, whatever the model or a saved preference says.
    let fuelNote: string | null = null;
    if (name === 'search_nearby_places') {
      const a = v.args as { category: string };
      const enforced = enforceFuelStop(a.category, input.userText);
      if (enforced !== a.category) {
        fuelNote = `The user explicitly asked for ${enforced === 'gas_station' ? 'gas' : 'charging'}, so ${enforced} was searched instead of ${a.category}. Use category ${enforced} for this stop.`;
        v.args = { ...a, category: enforced };
      }
    }
    const key = `${name}:${JSON.stringify(v.args)}`;
    if (name === 'compute_route') {
      // CP8-UAT-04: a route Google already could not find is never asked for again.
      const a = v.args as RouteArgs;
      const known = [a.origin, ...a.stops, a.destination].find((r) =>
        (state.unroutable ?? []).includes(r),
      );
      if ((state.failedRoutes ?? []).includes(key) || known) {
        const s = step(name);
        s.status = 'failed';
        s.error = 'no_route';
        s.summary = 'Not repeated: no driving route was found for this place before';
        answer(call, {
          error: 'no_route',
          message: `No driving route exists for ${known ?? 'these places'}. Do not use it again: ask the user for a different place.`,
        });
        return null;
      }
    }
    const s = step(name);
    if (key in state.cache) {
      // Already succeeded in this workflow: reuse, never repeat (FR-24).
      const cached = state.cache[key] as { result: unknown; summary: string };
      s.status = 'completed';
      s.reused = true;
      s.summary = `${cached.summary} (reused)`;
      answer(call, cached.result);
      return null;
    }
    const t0 = performance.now();
    try {
      const ran = await runTool(name, v.args, ctx);
      const result = fuelNote
        ? { ...(ran.result as Record<string, unknown>), fuel_note: fuelNote }
        : ran.result;
      const summary = fuelNote ? `${ran.summary} (as you asked)` : ran.summary;
      s.status = 'completed';
      s.summary = summary;
      s.ms = Math.round(performance.now() - t0);
      state.cache[key] = { result, summary };
      answer(call, result);
      await record({ type: 'tool_call', tool: name, success: true, latencyMs: s.ms });
      await save();
      return null;
    } catch (err) {
      s.ms = Math.round(performance.now() - t0);
      s.status = 'failed';
      if (err instanceof ToolUsageError) {
        s.error = err.code;
        s.summary = USAGE_SUMMARIES[err.code] ?? 'Skipped: the assistant adjusted its next step';
        answer(call, { error: err.code, message: err.message });
        await record({ type: 'tool_call', tool: name, success: false, errorCode: err.code });
        return null;
      }
      if (
        name === 'compute_route' &&
        err instanceof ProviderError &&
        (err.kind === 'not_found' || err.kind === 'invalid_request')
      ) {
        await record({ type: 'tool_call', tool: name, success: false, errorCode: err.kind });
        state.failedRoutes = [...(state.failedRoutes ?? []), key];
        answer(call, {
          error: 'no_route',
          message: 'No driving route exists for these places. The user is being asked.',
        });
        return routeFailure(v.args as RouteArgs, s);
      }
      if (
        err instanceof ProviderError &&
        (err.kind === 'not_found' || err.kind === 'invalid_request')
      ) {
        s.error = err.kind;
        s.summary = 'Nothing usable found';
        answer(call, { error: err.kind, message: 'The map service could not use this request.' });
        await record({ type: 'tool_call', tool: name, success: false, errorCode: err.kind });
        return null;
      }
      s.error =
        err instanceof BudgetExhausted
          ? 'budget_exhausted'
          : err instanceof ProviderError
            ? err.kind
            : 'error';
      s.summary = failedSummary(err);
      await record({ type: 'tool_call', tool: name, success: false, errorCode: s.error });
      if (err instanceof BudgetExhausted) return fail('budget_exhausted', true);
      if (err instanceof ProviderError) return providerFailure(err);
      throw err;
    }
  };

  const executeSave = async (call: ModelToolCall): Promise<RunOutcome | null> => {
    const v = validate(call);
    if (!v) return null;
    if (usesUnseenRef(call)) return null;
    proposed = v.args as SaveTripArgs;
    if (state.placeOnly && input.currentLocation && proposed.origin.ref !== 'CURRENT_LOCATION') {
      // CP8-UAT-01: a request that is only a place name goes to that place from here.
      const s = step('save_trip');
      s.status = 'failed';
      s.error = 'place_is_destination';
      s.summary = 'Refused: the place you named is where you are going (corrected automatically)';
      answer(call, {
        error: 'place_is_destination',
        message:
          'The request is only a place name, so that place is the destination and the origin is CURRENT_LOCATION. Propose the plan again that way.',
      });
      return null;
    }
    // R03: a fuel stop is the kind the user named, never the other kind.
    proposed = {
      ...proposed,
      stops: proposed.stops.map((st) => ({
        ...st,
        category: enforceFuelStop(st.category, input.userText),
      })),
    };
    // Deterministic destination check (R11, R01): before any route is computed.
    const problem = await checkPlaces(proposed);
    if (problem) {
      const s = step('save_trip');
      s.status = 'completed';
      s.summary = problem.summary;
      answer(call, { status: 'needs_user_choice' });
      if (problem.kind === 'none_found') {
        return fail('no_match', false, problem.question);
      }
      state.offeredRefs = problem.candidates.map((c) => c.ref);
      return {
        status: 'awaiting_clarification',
        question: problem.question,
        candidates: problem.candidates.map(candidateView),
      };
    }
    const s = step('save_trip');
    const t0 = performance.now();
    try {
      const result = await finalisePlan({
        proposal: proposed,
        state,
        userText: input.userText,
        currentLocation: input.currentLocation,
        timeZone: input.timeZone,
        now: now(),
        maps: input.maps,
        routeTimeoutMs: budget.finalisationTimeoutMs(),
        ...(input.savedPreferences ? { savedPreferences: input.savedPreferences } : {}),
      });
      s.ms = Math.round(performance.now() - t0);
      s.status = 'completed';
      if (result.kind === 'clarification') {
        s.summary = 'Needs one more detail';
        answer(call, { status: 'needs_clarification' });
        return { status: 'awaiting_clarification', question: result.message, candidates: [] };
      }
      const t = result.plan.totals;
      s.summary =
        `Final route with all stops: ${(t.distanceMeters / 1000).toFixed(1)} km, ` +
        `${Math.round(t.drivingSeconds / 60)} min driving. Plan checked: waiting for your confirmation`;
      answer(call, { status: 'awaiting_user_confirmation' });
      if (autoNote) result.plan.agent.notes.push(autoNote);
      return { status: 'awaiting_confirmation', plan: result.plan };
    } catch (err) {
      s.ms = Math.round(performance.now() - t0);
      s.status = 'failed';
      if (err instanceof ToolUsageError) {
        s.error = err.code;
        s.summary = 'Plan refused: it used a place no tool returned';
        answer(call, { error: err.code, message: err.message });
        return null;
      }
      if (
        err instanceof ProviderError &&
        (err.kind === 'not_found' || err.kind === 'invalid_request')
      ) {
        answer(call, { error: 'no_route' });
        return routeFailure(
          {
            origin: proposed.origin.ref,
            stops: proposed.stops.map((x) => x.ref),
            destination: proposed.destination.ref,
          },
          s,
        );
      }
      s.error =
        err instanceof BudgetExhausted
          ? 'budget_exhausted'
          : err instanceof ProviderError
            ? err.kind
            : 'error';
      s.summary = failedSummary(err);
      if (err instanceof BudgetExhausted) return fail('budget_exhausted', true);
      if (err instanceof ProviderError) return providerFailure(err);
      throw err;
    }
  };

  let autoContinued = false;
  let genericRedirected = false;
  let progressRedirected = false;
  let matchRedirected = false;
  let placeRedirected = false;
  let autoNote: string | null = null;

  const userText = input.userText;
  const reference = (): LatLng | null => input.currentLocation;
  const sameSearch = (p: PlaceEntry) =>
    state.places.filter((x) => x.via === 'geocode' && x.query === p.query);
  const picked = (p: PlaceEntry) => !!p.chosenByUser || (state.answeredRefs ?? []).includes(p.ref);

  /**
   * The one place a question is about, when the backend can tell it is a sure match:
   * the only distinct result for the user's own words, and its name matches them.
   */
  const sureSingle = (refs: string[]) => {
    if (refs.length !== 1) return null;
    const p = state.places.find((x) => x.ref === refs[0]);
    if (!p || p.via !== 'geocode' || !p.query || !groundedIn(p.query, userText)) return null;
    // Only an exact name with no known routing problem is confirmed for the user (CP8-UAT-04).
    if (!exactMatch(p.query, p) || (state.unroutable ?? []).includes(p.ref)) return null;
    const check = checkChoice({
      userWords: p.query,
      chosen: p,
      results: sameSearch(p),
      from: reference(),
      pickedByUser: false,
    });
    return check.ok && !isKindOnly(p.query) ? p : null;
  };

  /** A search for the user's words whose one distinct result surely matches them. */
  const sureMatchForRefusal = () => {
    const queries = [
      ...new Set(state.places.filter((x) => x.via === 'geocode' && x.query).map((x) => x.query!)),
    ];
    for (const q of queries) {
      const hits = state.places.filter((x) => x.via === 'geocode' && x.query === q);
      const sure = hits.length >= 1 ? sureSingle([hits[0]!.ref]) : null;
      if (sure && hits.length === 1) return sure;
    }
    return null;
  };

  const candidateView = (p: PlaceEntry) => ({
    ref: p.ref,
    placeId: p.placeId,
    name: p.name,
    address: p.address,
  });

  /** The user-facing question for a place Google found no driving route to. */
  const noRouteQuestion = (p: PlaceEntry) => ({
    question:
      `I found ${p.name}${p.address ? ` (${p.address})` : ''}, but no driving route to it ` +
      'could be found, so it may not be the place you meant. ' +
      'Please choose another place or type a different place or address.',
    summary: `No driving route to ${p.name.slice(0, 60)}: asking you for another place`,
  });

  /**
   * CP8-UAT-04: Google found no driving route. The place that has never been part of a
   * working route is the one to blame; the user is asked for another place, keeping
   * everything else they asked for. Nothing is claimed as found or corrected.
   */
  const routeFailure = (a: RouteArgs, s: StepRecord): RunOutcome => {
    const refs = [a.origin, ...a.stops, a.destination].filter((r) => r !== 'CURRENT_LOCATION');
    const routed = new Set(state.routedRefs ?? []);
    const untested = refs.filter((r) => !routed.has(r));
    const blamed =
      untested.length === 1
        ? untested[0]
        : a.stops.length === 0 && a.origin === 'CURRENT_LOCATION'
          ? a.destination
          : undefined;
    const place = blamed ? state.places.find((x) => x.ref === blamed) : undefined;
    s.status = 'failed';
    s.error = 'no_route';
    if (!place) {
      s.summary = 'No driving route between these places: asking you';
      return {
        status: 'awaiting_clarification',
        question:
          'A driving route could not be found between these places. ' +
          'Please type a different place or address for one of them.',
        candidates: [],
      };
    }
    state.unroutable = [...new Set([...(state.unroutable ?? []), place.ref])];
    const q = noRouteQuestion(place);
    s.summary = q.summary;
    // Other results of the same search that match the user's words are offered instead.
    const alternatives = place.query
      ? sameSearch(place).filter(
          (x) =>
            x.ref !== place.ref &&
            !(state.unroutable ?? []).includes(x.ref) &&
            matchStrength(place.query!, x) === 'strong',
        )
      : [];
    state.offeredRefs = alternatives.map((c) => c.ref);
    return {
      status: 'awaiting_clarification',
      question: q.question,
      candidates: alternatives.slice(0, 3).map(candidateView),
    };
  };

  type PlaceProblem =
    | { kind: 'question'; question: string; summary: string; candidates: PlaceEntry[] }
    | { kind: 'none_found'; question: string; summary: string };

  /**
   * Every named place in the proposal must be what the user meant (R11, R01).
   * Generic stops found by a category search are not names and are not checked.
   */
  const checkPlaces = async (p: SaveTripArgs): Promise<PlaceProblem | null> => {
    const named: { ref: string; label: string }[] = [
      { ref: p.destination.ref, label: p.destination.label },
      ...p.stops.map((x) => ({ ref: x.ref, label: x.label })),
      ...(p.origin.ref === 'CURRENT_LOCATION'
        ? []
        : [{ ref: p.origin.ref, label: p.origin.label }]),
    ];
    for (const n of named) {
      const place = state.places.find((x) => x.ref === n.ref);
      if (place && (state.unroutable ?? []).includes(place.ref)) {
        // CP8-UAT-04: a place with no driving route is never planned, even if picked.
        return { kind: 'question', ...noRouteQuestion(place), candidates: [] };
      }
      if (!place || place.via !== 'geocode' || picked(place)) continue;
      // The user's own words for this place: the label if they wrote it, else the search.
      const userWords = mentionedIn(n.label, userText) ? n.label : (place.query ?? n.label);
      const shown = userWords.slice(0, 60);
      if (!groundedIn(userWords, userText)) {
        // A name the model supplied itself: the user confirms it first.
        return {
          kind: 'question',
          question: `Did you mean ${place.name}? I want to be sure before planning the route.`,
          summary: `Checked “${place.name.slice(0, 60)}”: not named by you, so asking first`,
          candidates: [place],
        };
      }
      let results = sameSearch(place);
      if (isKindOnly(userWords) && place.query && !isKindOnly(place.query)) {
        // "the mall" was narrowed to one specific mall: look at all of them first.
        results = [...results, ...(await searchUserWords(userWords))];
      }
      const check = checkChoice({
        userWords,
        chosen: place,
        results,
        from: reference(),
        pickedByUser: false,
      });
      if (check.ok) {
        // A name only similar to the user's words (a typo match), far away: confirm it.
        const from = reference();
        if (
          from &&
          !isKindOnly(userWords) &&
          !exactMatch(userWords, place) &&
          haversineMeters(from, place.location) > FAR_SIMILAR_M
        ) {
          return {
            kind: 'question',
            question:
              `The closest name I found for “${shown}” is ${place.name}` +
              `${place.address ? ` (${place.address})` : ''}, far from your location. ` +
              'Is that the place you mean? If not, type a different place or address.',
            summary: `Checked “${shown}”: only a similar name, far away, so asking you`,
            candidates: [place],
          };
        }
        continue;
      }
      if (check.reason === 'ambiguous') {
        return {
          kind: 'question',
          question: `“${shown}” could be more than one place. Which one do you mean?`,
          summary: `Checked “${shown}”: several places match, so asking you`,
          candidates: check.options.slice(0, 5),
        };
      }
      if (check.options.length === 0) {
        return {
          kind: 'none_found',
          question: `I couldn't find “${shown}”. Please check the name, or enter an address.`,
          summary: `Checked “${shown}”: no place with this name was found`,
        };
      }
      return {
        kind: 'question',
        question:
          `I couldn't find an exact match for “${shown}”. These are the closest places found. ` +
          'Pick one only if it is what you meant, or type a different place.',
        summary: `Checked “${shown}”: no exact match, so asking you`,
        candidates: check.options.slice(0, 3),
      };
    }
    return null;
  };

  /** One extra search for a vague name the model had narrowed down on its own. */
  const searchUserWords = async (words: string): Promise<PlaceEntry[]> => {
    try {
      const { result } = await runTool(
        'geocode_place',
        { query: words.slice(0, 120), near: input.currentLocation ? 'CURRENT_LOCATION' : null },
        ctx,
      );
      const refs = (result as { candidates: { ref: string }[] }).candidates.map((c) => c.ref);
      return state.places.filter((x) => refs.includes(x.ref));
    } catch {
      return [];
    }
  };

  // ---------------------------------------------------------------- loop
  if (savedQuestion) {
    // Decided by the backend before any model call (E03).
    const s = step('saved_places');
    s.status = 'completed';
    s.summary = 'Checked your saved places: one more detail needed';
    state.offeredRefs = savedQuestion.candidates.map((c) => c.ref);
    // The question is part of the conversation, so the model reads the answer in context.
    transcript.messages.push({
      role: 'assistant',
      content: JSON.stringify({
        kind: 'clarification',
        message: savedQuestion.question,
        candidate_refs: state.offeredRefs,
      }),
    });
    return await finish({
      status: 'awaiting_clarification',
      question: savedQuestion.question,
      candidates: savedQuestion.candidates.map(candidateView),
    });
  }
  try {
    // A retry first finishes the calls that were interrupted.
    if (transcript.pending.length > 0) {
      const outcome = await executePending();
      if (outcome) return await finish(outcome);
    }

    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const timeoutMs = budget.modelTimeoutMs();
      let modelTurn;
      try {
        modelTurn = await input.model.runTurn({
          messages: transcript.messages,
          tools: TOOL_SPECS,
          finalSchema: FINAL_ANSWER_JSON,
          timeoutMs,
        });
      } catch (err) {
        await record({
          type: 'llm_call',
          model: input.model.model,
          success: false,
          errorCode: err instanceof ProviderError ? err.kind : 'error',
        });
        if (err instanceof ProviderError) {
          return await finish(
            err.kind === 'timeout'
              ? fail('budget_exhausted', true)
              : // A request the AI service rejects is a server set-up problem, not a blip.
                err.kind === 'invalid_request'
                ? fail('provider_configuration', false)
                : providerFailure(err),
          );
        }
        throw err;
      }
      budget.recordModelTime(modelTurn.latencyMs);
      state.turns += 1;
      state.aiMs += modelTurn.latencyMs;
      await record({
        type: 'llm_call',
        model: modelTurn.model,
        success: modelTurn.kind !== 'refusal',
        latencyMs: modelTurn.latencyMs,
        usage: modelTurn.usage,
        costUsd: estimateCostUsd(modelTurn.model, modelTurn.usage),
      });

      if (modelTurn.kind === 'refusal') return await finish(fail('model_refused', false));

      if (modelTurn.kind === 'tool_calls') {
        transcript.messages.push({ role: 'assistant', content: null, tool_calls: modelTurn.calls });
        transcript.pending = [...modelTurn.calls];
        const outcome = await executePending();
        if (outcome) return await finish(outcome);
        continue;
      }

      // A final JSON answer: clarification or cannot_plan.
      transcript.messages.push({ role: 'assistant', content: modelTurn.content });
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(modelTurn.content);
      } catch {
        parsedJson = undefined;
      }
      const final = FinalAnswerSchema.safeParse(parsedJson);
      if (!final.success) {
        // Rejected; nothing runs. One correction is allowed within the budget (FR-18).
        const s = step('model_reply');
        s.status = 'failed';
        s.error = 'invalid_model_output';
        s.summary = 'Refused an answer that did not match the required format';
        transcript.messages.push({
          role: 'user',
          content: `${BACKEND_PREFIX} Your last reply did not match the required JSON format. Reply again using a tool or the JSON format.`,
        });
        continue;
      }
      if (final.data.kind === 'cannot_plan') {
        // A false "no exact match": the only place found for the user's words has those
        // words in its name (e.g. "Signal Hill" → "Signal Hill National Historic Site").
        const aboutMatch = /exact match|no match|couldn.?t find|could not find|not found/i.test(
          final.data.message,
        );
        const named = sureMatchForRefusal();
        if (aboutMatch && named && !matchRedirected && turn < MAX_TURNS) {
          matchRedirected = true;
          const s = step('model_reply');
          s.status = 'completed';
          s.summary = `“${(named.query ?? '').slice(0, 60)}” was found: continuing (corrected automatically)`;
          transcript.messages.push({
            role: 'user',
            content: `${BACKEND_PREFIX} ${named.ref} is the only place found for the user's words and its name contains them, so it is an exact match. Use it and continue planning.`,
          });
          continue;
        }
        // Giving up after a route was found is not a real refusal (R10): finish the plan.
        const route = state.routes.at(-1);
        if (route && !progressRedirected && turn < MAX_TURNS) {
          progressRedirected = true;
          const s = step('model_reply');
          s.status = 'completed';
          s.summary = 'The route was already found: finishing the plan (corrected automatically)';
          transcript.messages.push({
            role: 'user',
            content: `${BACKEND_PREFIX} You already have ${route.ref} to a verified destination. Do not give up: search for any stops the user asked for, then call save_trip alone. save_trip only proposes the plan; the user confirms it in the app.`,
          });
          continue;
        }
        // "No driving trip found" for a request that asks to be taken somewhere by car,
        // whose destination the user's own words found exactly (R10, e.g. a typo such as
        // "tget me to the torbay beach"): continue, once. Other modes are real refusals.
        if (
          named &&
          !matchRedirected &&
          !progressRedirected &&
          looksLikeDrivingRequest(userText) &&
          turn < MAX_TURNS
        ) {
          matchRedirected = true;
          const s = step('model_reply');
          s.status = 'completed';
          s.summary = `“${(named.query ?? '').slice(0, 60)}” was found: continuing (corrected automatically)`;
          transcript.messages.push({
            role: 'user',
            content: `${BACKEND_PREFIX} The user asked to be taken somewhere, and ${named.ref} is the only place found for their words, an exact match. This is a driving trip to it: continue planning. Answer cannot_plan again only if the request is truly not a driving trip.`,
          });
          continue;
        }
        // No destination named at all: every place searched for was only a kind of place
        // ("gas, a pharmacy and coffee"). That is a missing destination, not a place that
        // could not be found: ask for it (CP8, assessment conflict example).
        const searched = [
          ...new Set(state.places.filter((x) => x.via === 'geocode').map((x) => x.query ?? '')),
        ];
        const geocodeSteps = state.steps.filter((x) => x.tool === 'geocode_place');
        if (
          geocodeSteps.length > 0 &&
          (searched.length === 0 || searched.every((q) => stopKindOnly(q))) &&
          geocodeQueriesKindOnly(transcript.messages)
        ) {
          const s = step('model_reply');
          s.status = 'completed';
          s.summary = 'No destination in the request: asking you';
          return await finish({
            status: 'awaiting_clarification',
            question: 'Where are you going? I need a destination to plan the route.',
            candidates: [],
          });
        }
        return await finish(fail('cannot_plan', false, userFacing(final.data.message)));
      }
      // CP8-UAT-01: "where do you want to go from <the place>?" for a request that is only
      // that place's name: it is the destination, so the trip starts here (once).
      if (
        state.placeOnly &&
        input.currentLocation &&
        !placeRedirected &&
        final.data.candidate_refs.length <= 1 &&
        /\b(where|destination|going|go to|travel|head(ing)? to|from)\b/i.test(final.data.message) &&
        turn < MAX_TURNS
      ) {
        placeRedirected = true;
        const s = step('model_reply');
        s.status = 'completed';
        s.summary =
          'The place you named is your destination: planning from your location (corrected automatically)';
        transcript.messages.push({
          role: 'user',
          content: `${BACKEND_PREFIX} The request is only a place name, so it is the DESTINATION and the trip starts at CURRENT_LOCATION. Do not ask where the user is going: plan the trip to that place.`,
        });
        continue;
      }
      // A single verified match is not ambiguous (FR-07): if the model only asks the
      // user to confirm the one place their own words found, continue with it (once).
      const single = sureSingle(final.data.candidate_refs);
      if (single && !autoContinued && turn < MAX_TURNS) {
        autoContinued = true;
        autoNote = `Only one place matched “${single.query}”, so it was used without asking.`;
        const s = step('model_reply');
        s.status = 'completed';
        s.summary = `Only one match for “${(single.query ?? '').slice(0, 60)}”: using it`;
        transcript.messages.push({
          role: 'user',
          content: `${BACKEND_PREFIX} ${single.ref} is the only place that matched the user's words, so it is not ambiguous. Use it without asking and continue planning.`,
        });
        continue;
      }
      // Generic stops are never ambiguous (prompt rule 6): if every candidate came from an
      // along-route search, tell the model once to take the first result and carry on.
      const refs = final.data.candidate_refs;
      const allGeneric =
        refs.length > 0 &&
        refs.every((ref) => state.places.find((x) => x.ref === ref)?.via === 'search');
      if (allGeneric && !genericRedirected && turn < MAX_TURNS) {
        genericRedirected = true;
        const s = step('model_reply');
        s.status = 'completed';
        s.summary = 'Took the first stop found instead of asking (corrected automatically)';
        transcript.messages.push({
          role: 'user',
          content: `${BACKEND_PREFIX} Generic stops are never ambiguous. Do not ask the user which one: use the first candidate each search returned and continue planning.`,
        });
        continue;
      }
      const candidates = final.data.candidate_refs.flatMap((ref) => {
        const p = state.places.find((x) => x.ref === ref);
        return p ? [{ ref: p.ref, placeId: p.placeId, name: p.name, address: p.address }] : [];
      });
      // Internal references never reach the user: "place:2" becomes the place's name.
      const question = userFacing(
        final.data.message.replace(/place:\d{1,3}/g, (ref) => {
          const p = state.places.find((x) => x.ref === ref);
          return p ? p.name.slice(0, 80) : 'that place';
        }),
      );
      state.offeredRefs = candidates.map((c) => c.ref);
      return await finish({ status: 'awaiting_clarification', question, candidates });
    }
    return await finish(fail('turn_limit', true));
  } catch (err) {
    if (err instanceof BudgetExhausted) return await finish(fail('budget_exhausted', true));
    throw err;
  }
}

export { PROMPT_VERSION };

type RouteArgs = { origin: string; stops: string[]; destination: string };

/** True when every place the model searched for by name was only a kind of place. */
function geocodeQueriesKindOnly(messages: ModelMessage[]): boolean {
  const queries: string[] = [];
  for (const m of messages) {
    if (m.role !== 'assistant' || !m.tool_calls) continue;
    for (const c of m.tool_calls) {
      if (c.function.name !== 'geocode_place') continue;
      try {
        queries.push(String((JSON.parse(c.function.arguments) as { query?: unknown }).query ?? ''));
      } catch {
        return false;
      }
    }
  }
  return queries.length > 0 && queries.every((q) => stopKindOnly(q));
}

/** Words for the kinds of stop HariNav searches along a route (not destinations such as "the mall"). */
const STOP_KIND_WORDS = new Set([
  'gas',
  'gasoline',
  'petrol',
  'fuel',
  'diesel',
  'station',
  'coffee',
  'cafe',
  'espresso',
  'pharmacy',
  'drugstore',
  'drug',
  'grocery',
  'groceries',
  'supermarket',
  'atm',
  'bank',
  'cash',
  'charging',
  'charger',
  'ev',
  'restaurant',
  'food',
  'fast',
  'shop',
  'store',
]);
function stopKindOnly(q: string): boolean {
  const w = words(q);
  return w.length > 0 && w.every((x) => STOP_KIND_WORDS.has(x));
}

/** The saved fuel type for the model's context: an enum value only (Capability D). */
function savedFuelType(saved: AppliedPreference[] | undefined) {
  const v = saved?.find((p) => p.key === 'preferred_fuel_type')?.value;
  return v === 'regular' || v === 'premium' || v === 'diesel' || v === 'electric' ? v : null;
}

/** Model text for the user never shows internal tool names or references (R10). */
export function userFacing(message: string): string {
  const internal =
    /\b(save_trip|geocode_place|search_nearby_places|compute_route|estimate_stop_duration|CURRENT_LOCATION|route:\d+|place:\d+)\b/;
  return internal.test(message)
    ? 'I could not finish this plan. You can try again, or plan the trip yourself with the places found so far.'
    : message;
}
