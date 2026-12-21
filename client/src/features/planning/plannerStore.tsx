import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  type Dispatch,
  type ReactNode,
} from 'react';
import {
  ApiError,
  apiGet,
  type DeadlineSpec,
  type LatLng,
  type ManualPrefill,
  type PrefillPlace,
  type PlanResponse,
  type StopCategory,
  type TripPlan,
  type WorkflowView,
} from '../../api/client';
import type { PickedPlace } from '../manual-planner/PlaceInput';

/**
 * Shared planner state (CP4 fix CP4-02).
 *
 * The two planners ("Ask HariNav (AI)" and "Plan it myself") used to keep their
 * state inside their own components, so switching tabs destroyed an unfinished
 * trip. Both drafts now live here, above the tabs, and survive tab switches.
 *
 * Rules:
 * - Switching tabs never calls the AI or Google: the AI draft keeps the workflow
 *   id and its last view (refreshed from our own database only).
 * - The AI planner's verified places can be copied into the manual planner
 *   (place IDs and labels only). A manual draft the user has edited is never
 *   overwritten silently: the user is asked first.
 * - Nothing is ever confirmed or saved from here.
 * - Memory only: nothing is written to the browser's storage, so a reload,
 *   a new session or a sign-out starts empty.
 */

export interface StopDraft {
  key: string;
  place: PickedPlace | null;
  category: StopCategory;
  minutes: string;
}

export interface ManualDraft {
  originMode: 'current' | 'place';
  origin: PickedPlace | null;
  destination: PickedPlace | null;
  stops: StopDraft[];
  avoidTolls: boolean;
  avoidHighways: boolean;
  /** R02: arrival deadline or trip-length limit (same kinds as the AI planner, DEC-45). */
  deadlineKind: 'none' | DeadlineSpec['kind'];
  /** "HH:MM", for a clock deadline. */
  deadlineTime: string;
  deadlineDay: 'today' | 'tomorrow';
  /** Whole minutes, for "within" and trip-length limits. */
  deadlineMinutes: string;
  /** E04: an optional name for the trip, used when it is saved. */
  name: string;
  /** The last planned route for exactly these inputs; cleared by any change. */
  result: PlanResponse | null;
  /** The GPS fix a "current location" plan was made from. */
  plannedFrom: LatLng | null;
  /** True once the user changed anything by hand since the last fill or reset. */
  edited: boolean;
  /** CP8-UAT-05: a planned route was discarded by a change; it must be planned again. */
  needsReplan: boolean;
  /** Which AI hand-over filled this draft (workflow id + content signature). */
  sourceKey: string | null;
}

export interface AiDraft {
  text: string;
  answer: string;
  workflow: WorkflowView | null;
  /** E04: an optional name for the trip, used when it is saved. */
  name: string;
}

/** An AI hand-over that could not be applied because the manual draft was edited. */
export interface PendingTransfer {
  key: string;
  prefill: ManualPrefill;
}

export interface PlannerState {
  mode: 'ai' | 'manual';
  ai: AiDraft;
  manual: ManualDraft;
  pendingTransfer: PendingTransfer | null;
  /** Hand-overs the user chose not to apply (so they are not offered again). */
  declinedKey: string | null;
}

export type ManualPatch = Partial<
  Pick<
    ManualDraft,
    | 'originMode'
    | 'origin'
    | 'destination'
    | 'stops'
    | 'avoidTolls'
    | 'avoidHighways'
    | 'deadlineKind'
    | 'deadlineTime'
    | 'deadlineDay'
    | 'deadlineMinutes'
  >
>;

export type PlannerAction =
  | { type: 'mode'; mode: 'ai' | 'manual' }
  | { type: 'ai/text'; text: string }
  | { type: 'ai/answer'; answer: string }
  | { type: 'ai/name'; name: string }
  | { type: 'ai/workflow'; workflow: WorkflowView | null }
  | { type: 'ai/patchPlan'; plan: WorkflowView['plan'] }
  | { type: 'ai/reset' }
  | { type: 'manual/edit'; patch: ManualPatch }
  /** A change the app made, not the user (e.g. location failed): not an "edit". */
  | { type: 'manual/auto'; patch: ManualPatch }
  | { type: 'manual/result'; result: PlanResponse; plannedFrom: LatLng | null }
  /** The user chose another of the returned routes (E02): same inputs, new totals. */
  | { type: 'manual/patchPlan'; plan: TripPlan }
  /** The trip name only: it never invalidates the planned route. */
  | { type: 'manual/name'; name: string }
  | { type: 'manual/invalidate' }
  | { type: 'manual/reset' }
  /** Hand the AI planner's places to the manual planner and switch to it. */
  | { type: 'transfer'; workflowId: string; prefill: ManualPrefill }
  /** The user explicitly asked for the AI plan again (replaces their edits). */
  | { type: 'transfer/apply'; workflowId: string; prefill: ManualPrefill }
  | { type: 'transfer/accept' }
  | { type: 'transfer/decline' }
  | { type: 'resetAll' };

export const emptyManual = (): ManualDraft => ({
  originMode: 'current',
  origin: null,
  destination: null,
  stops: [],
  avoidTolls: false,
  avoidHighways: false,
  deadlineKind: 'none',
  deadlineTime: '',
  deadlineDay: 'today',
  deadlineMinutes: '',
  name: '',
  result: null,
  plannedFrom: null,
  edited: false,
  needsReplan: false,
  sourceKey: null,
});

export const initialPlannerState = (): PlannerState => ({
  mode: 'ai',
  ai: { text: '', answer: '', workflow: null, name: '' },
  manual: emptyManual(),
  pendingTransfer: null,
  declinedKey: null,
});

export const newStop = (): StopDraft => ({
  key: crypto.randomUUID(),
  place: null,
  category: 'other',
  minutes: '',
});

/** True when the prefill carries anything worth copying. */
export function hasContent(p: ManualPrefill | null | undefined): p is ManualPrefill {
  return (
    !!p && (!!p.destination || p.stops.length > 0 || p.origin?.kind === 'place' || !!p.deadline)
  );
}

export function transferKey(workflowId: string, prefill: ManualPrefill) {
  return `${workflowId}:${JSON.stringify(prefill)}`;
}

/** Builds a manual draft from the AI hand-over. */
export function draftFromPrefill(p: ManualPrefill, sourceKey: string): ManualDraft {
  const place = (x: PrefillPlace) => ({
    placeId: x.placeId,
    label: x.label,
    displayName: x.displayName,
    secondaryText: x.secondaryText,
    ...(x.labelSource ? { labelSource: x.labelSource } : {}),
  });
  return {
    ...emptyManual(),
    originMode: p.origin?.kind === 'place' ? 'place' : 'current',
    origin: p.origin?.kind === 'place' ? place(p.origin) : null,
    destination: p.destination ? place(p.destination) : null,
    stops: p.stops.map((s) => ({
      key: crypto.randomUUID(),
      place: place(s),
      category: s.category,
      minutes: s.minutes ? String(s.minutes) : '',
    })),
    avoidTolls: p.avoidTolls ?? false,
    avoidHighways: p.avoidHighways ?? false,
    ...deadlineFields(p.deadline ?? null),
    name: p.name ?? '',
    sourceKey,
  };
}

/** The form fields for a deadline. */
export function deadlineFields(
  d: DeadlineSpec | null,
): Pick<ManualDraft, 'deadlineKind' | 'deadlineTime' | 'deadlineDay' | 'deadlineMinutes'> {
  if (!d)
    return { deadlineKind: 'none', deadlineTime: '', deadlineDay: 'today', deadlineMinutes: '' };
  return d.kind === 'clock'
    ? { deadlineKind: 'clock', deadlineTime: d.time, deadlineDay: d.day, deadlineMinutes: '' }
    : {
        deadlineKind: d.kind,
        deadlineTime: '',
        deadlineDay: 'today',
        deadlineMinutes: String(d.minutes),
      };
}

/** The deadline the form describes; undefined when it is incomplete or invalid. */
export function deadlineFromDraft(d: ManualDraft): DeadlineSpec | null | undefined {
  if (d.deadlineKind === 'none') return null;
  if (d.deadlineKind === 'clock') {
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(d.deadlineTime)
      ? { kind: 'clock', time: d.deadlineTime, day: d.deadlineDay }
      : undefined;
  }
  const minutes = /^\d+$/.test(d.deadlineMinutes) ? Number(d.deadlineMinutes) : NaN;
  return minutes >= 1 && minutes <= 1440 ? { kind: d.deadlineKind, minutes } : undefined;
}

/** What the AI planner can hand over right now, if anything. */
export function aiHandOver(ai: AiDraft): { workflowId: string; prefill: ManualPrefill } | null {
  const w = ai.workflow;
  if (!w || w.status === 'processing' || !hasContent(w.fallback)) return null;
  return { workflowId: w.id, prefill: w.fallback };
}

function applyTransfer(
  state: PlannerState,
  workflowId: string,
  prefill: ManualPrefill,
): PlannerState {
  const key = transferKey(workflowId, prefill);
  if (state.manual.sourceKey === key) return { ...state, pendingTransfer: null };
  if (!state.manual.edited) {
    return { ...state, manual: draftFromPrefill(prefill, key), pendingTransfer: null };
  }
  // The user has their own edits: ask, never overwrite silently.
  if (state.declinedKey === key) return state;
  return { ...state, pendingTransfer: { key, prefill } };
}

export function plannerReducer(state: PlannerState, action: PlannerAction): PlannerState {
  switch (action.type) {
    case 'mode': {
      const next = { ...state, mode: action.mode };
      // Moving to the manual tab takes over the AI planner's places when that is safe.
      const handOver = action.mode === 'manual' ? aiHandOver(state.ai) : null;
      return handOver ? applyTransfer(next, handOver.workflowId, handOver.prefill) : next;
    }
    case 'transfer':
      return applyTransfer({ ...state, mode: 'manual' }, action.workflowId, action.prefill);
    case 'transfer/apply': {
      const key = transferKey(action.workflowId, action.prefill);
      return { ...state, manual: draftFromPrefill(action.prefill, key), pendingTransfer: null };
    }
    case 'transfer/accept':
      if (!state.pendingTransfer) return state;
      return {
        ...state,
        manual: draftFromPrefill(state.pendingTransfer.prefill, state.pendingTransfer.key),
        pendingTransfer: null,
      };
    case 'transfer/decline':
      return state.pendingTransfer
        ? { ...state, declinedKey: state.pendingTransfer.key, pendingTransfer: null }
        : state;
    case 'ai/text':
      return { ...state, ai: { ...state.ai, text: action.text } };
    case 'ai/answer':
      return { ...state, ai: { ...state.ai, answer: action.answer } };
    case 'ai/name':
      return { ...state, ai: { ...state.ai, name: action.name } };
    case 'ai/workflow':
      return { ...state, ai: { ...state.ai, workflow: action.workflow } };
    case 'ai/patchPlan':
      return state.ai.workflow
        ? { ...state, ai: { ...state.ai, workflow: { ...state.ai.workflow, plan: action.plan } } }
        : state;
    case 'ai/reset':
      // Keeps the typed request so it can be edited and sent again.
      return { ...state, ai: { ...state.ai, answer: '', workflow: null, name: '' } };
    case 'manual/edit':
      return {
        ...state,
        manual: {
          ...state.manual,
          ...action.patch,
          result: null,
          plannedFrom: null,
          edited: true,
          needsReplan: state.manual.needsReplan || state.manual.result !== null,
        },
        pendingTransfer: null,
      };
    case 'manual/auto':
      return {
        ...state,
        manual: { ...state.manual, ...action.patch, result: null, plannedFrom: null },
      };
    case 'manual/result':
      return {
        ...state,
        manual: {
          ...state.manual,
          result: action.result,
          plannedFrom: action.plannedFrom,
          needsReplan: false,
        },
      };
    case 'manual/patchPlan':
      return state.manual.result
        ? {
            ...state,
            manual: { ...state.manual, result: { ...state.manual.result, plan: action.plan } },
          }
        : state;
    case 'manual/name':
      return { ...state, manual: { ...state.manual, name: action.name } };
    case 'manual/invalidate':
      return state.manual.result
        ? { ...state, manual: { ...state.manual, result: null, plannedFrom: null } }
        : state;
    case 'manual/reset':
      return { ...state, manual: emptyManual(), pendingTransfer: null };
    case 'resetAll':
      return initialPlannerState();
  }
}

/**
 * CP8-UAT-05: the AI plan was copied to "Plan it myself" and then changed there. The
 * edited trip is the current one; the AI plan is kept for reference (and can be
 * restored), but it can no longer be started or saved, so two different versions of
 * the same trip are never both actionable.
 */
export function aiSuperseded(state: PlannerState): boolean {
  const w = state.ai.workflow;
  return !!w && state.manual.edited && !!state.manual.sourceKey?.startsWith(`${w.id}:`);
}

/** The plan to draw on the map for the visible planner. */
export function visiblePlan(state: PlannerState): TripPlan | null {
  if (state.mode === 'manual') return state.manual.result?.plan ?? null;
  const w = state.ai.workflow;
  return w?.status === 'awaiting_confirmation' ? w.plan : null;
}

const POLL_MS = 600;

const Ctx = createContext<{ state: PlannerState; dispatch: Dispatch<PlannerAction> } | null>(null);

export function PlannerProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(plannerReducer, undefined, initialPlannerState);
  const workflow = state.ai.workflow;

  // Follow a background AI run until it stops, whichever tab is open. Reads our
  // own database only; never starts AI or Google work.
  useEffect(() => {
    if (!workflow || workflow.status !== 'processing') return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiGet<{ workflow: WorkflowView }>(`/workflows/${workflow.id}`)
        .then((r) => !cancelled && dispatch({ type: 'ai/workflow', workflow: r.workflow }))
        .catch((e: unknown) => {
          if (cancelled) return;
          const message = e instanceof ApiError ? e.message : 'Lost contact with the server.';
          dispatch({
            type: 'ai/workflow',
            workflow: {
              ...workflow,
              status: 'failed',
              error: { code: 'connection', message, retryable: false },
            },
          });
        });
    }, POLL_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [workflow]);

  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePlanner() {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePlanner must be used inside <PlannerProvider>');
  return v;
}

/** Re-reads an AI workflow from our server (database only). */
export function useRefreshWorkflow() {
  const { dispatch } = usePlanner();
  return useCallback(
    async (id: string) => {
      const r = await apiGet<{ workflow: WorkflowView }>(`/workflows/${id}`);
      dispatch({ type: 'ai/workflow', workflow: r.workflow });
      return r.workflow;
    },
    [dispatch],
  );
}
