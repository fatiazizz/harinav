import { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  apiPost,
  type AgentTripPlan,
  type Alternative,
  type WorkflowView,
} from '../../api/client';
import { formatClock, spareText } from '../../lib/format';
import type { LocationState } from '../location/useCurrentLocation';
import { PlanSummary } from '../manual-planner/ManualPlanner';
import { PlanActions, RouteChoice, type PlanContext } from '../planning/PlanActions';
import {
  aiHandOver,
  aiSuperseded,
  hasContent,
  usePlanner,
  useRefreshWorkflow,
} from '../planning/plannerStore';

const MAX_TEXT = 1000;
/** How long "Plan with AI" waits for a location that is still being found. */
const LOCATION_WAIT_MS = 8000;

const TOOL_NAMES: Record<string, string> = {
  geocode_place: 'Find place',
  search_nearby_places: 'Find stops along the route',
  compute_route: 'Route',
  estimate_stop_duration: 'Stop time',
  save_trip: 'Final route and checks',
  model_reply: 'Assistant reply',
};

interface Props {
  location: { state: LocationState; request: () => void };
  ctx: PlanContext;
}

/**
 * AI trip planning (Capability A). The user describes the trip in their own
 * words; the backend agent looks places up, routes, and proposes a plan that
 * the user must confirm. Progress is shown step by step. The request, the
 * answers and the latest proposal live in the shared planner store, so they
 * survive switching to the manual planner and back.
 */
export function AiPlanner({ location, ctx }: Props) {
  const { state, dispatch } = usePlanner();
  const { text, answer, workflow } = state.ai;
  const refresh = useRefreshWorkflow();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** CP8-UAT-07: an AI request allowance ran out; the typed request is kept. */
  const [limited, setLimited] = useState(false);
  const [waitingForLocation, setWaitingForLocation] = useState(false);

  const loc = location.state;
  const gps = loc.status === 'ready' ? loc.position : null;
  const processing = workflow?.status === 'processing';
  const superseded = aiSuperseded(state);

  // On returning to this tab, re-read the workflow from our database (no AI or
  // Google calls), so a run that finished meanwhile shows its result.
  const workflowId = workflow?.id;
  useEffect(() => {
    if (workflowId) void refresh(workflowId).catch(() => undefined);
  }, [workflowId, refresh]);

  async function act<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
    setBusy(label);
    setError(null);
    setLimited(false);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
      setLimited(e instanceof ApiError && e.code === 'rate_limited');
      return null;
    } finally {
      setBusy(null);
    }
  }

  const send = () =>
    act('start', async () => {
      const r = await apiPost<{ workflowId: string }>('/trips/plan', {
        text: text.trim(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        // Only a position the browser is sharing right now; never a remembered one.
        location: location.state.status === 'ready' ? location.state.position : null,
      });
      dispatch({ type: 'ai/answer', answer: '' });
      await refresh(r.workflowId);
    });

  // If the position is still being found (permission was already granted),
  // wait for it briefly instead of planning without a start (CP4-05).
  const sendAfterLocation = useRef(send);
  sendAfterLocation.current = send;
  useEffect(() => {
    if (!waitingForLocation) return;
    if (loc.status !== 'locating') {
      setWaitingForLocation(false);
      void sendAfterLocation.current();
      return;
    }
    const timer = window.setTimeout(() => {
      setWaitingForLocation(false);
      void sendAfterLocation.current();
    }, LOCATION_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waitingForLocation, loc.status]);

  function start() {
    if (loc.status === 'locating') setWaitingForLocation(true);
    else void send();
  }

  const clarify = (candidateRef: string | null) =>
    act('clarify', async () => {
      await apiPost(`/workflows/${workflow!.id}/clarify`, {
        answer: candidateRef ? null : answer.trim(),
        candidateRef,
        location: gps,
      });
      dispatch({ type: 'ai/answer', answer: '' });
      await refresh(workflow!.id);
    });

  const retry = () =>
    act('retry', async () => {
      await apiPost(`/workflows/${workflow!.id}/retry`, { location: gps });
      await refresh(workflow!.id);
    });

  const adjust = (body: object) =>
    act('adjust', async () => {
      const r = await apiPost<{ plan: AgentTripPlan }>(`/workflows/${workflow!.id}/adjust`, body);
      dispatch({ type: 'ai/patchPlan', plan: r.plan });
      // Keeps the hand-over to the manual planner in step with the adjusted plan.
      await refresh(workflow!.id);
    });

  function reset() {
    dispatch({ type: 'ai/reset' });
    setError(null);
  }

  const canStart =
    text.trim().length >= 3 &&
    text.length <= MAX_TEXT &&
    !busy &&
    !processing &&
    !waitingForLocation;

  return (
    <section className="planner ai-planner" aria-labelledby="ai-title">
      <h2 id="ai-title">Describe your trip</h2>

      {!workflow && (
        <>
          <label className="sr-only" htmlFor="ai-request">
            Trip request
          </label>
          <textarea
            id="ai-request"
            rows={4}
            maxLength={MAX_TEXT}
            value={text}
            onChange={(e) => dispatch({ type: 'ai/text', text: e.target.value })}
            placeholder="e.g. Drive me to Avalon Mall, stop for gas and then coffee on the way. I need to be there by 5:30 pm."
          />
          <p className="field-hint">
            {gps
              ? 'Starting from your current location unless you name another start.'
              : loc.status === 'locating'
                ? 'Finding your location…'
                : 'Your location is not available, so say where you are starting from.'}{' '}
            Your exact location is used for map searches and is never sent to the AI.
            {loc.status === 'idle' && (
              <>
                {' '}
                <button type="button" className="link" onClick={location.request}>
                  Use my location
                </button>
              </>
            )}
          </p>
          <button type="button" className="primary" disabled={!canStart} onClick={start}>
            {waitingForLocation
              ? 'Waiting for your location…'
              : busy === 'start'
                ? 'Starting…'
                : 'Plan with AI'}
          </button>
        </>
      )}

      {workflow && (
        <>
          <blockquote className="request">{workflow.request}</blockquote>
          <Steps workflow={workflow} />
        </>
      )}

      {processing && (
        <p className="muted" aria-live="polite">
          Planning… this usually takes 5–10 seconds.
        </p>
      )}

      {workflow?.status === 'awaiting_clarification' && workflow.clarification && (
        <div className="clarify" aria-live="polite">
          <p className="question">{workflow.clarification.question}</p>
          {workflow.clarification.candidates.length > 0 && (
            <ul className="candidates">
              {workflow.clarification.candidates.map((c) => (
                <li key={c.ref}>
                  <button
                    type="button"
                    className="candidate"
                    disabled={!!busy || !workflow.canClarify}
                    onClick={() => void clarify(c.ref)}
                  >
                    <strong>{c.name}</strong>
                    <span className="muted small">{c.address}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {workflow.canClarify && (
            <div className="answer-row">
              <label className="sr-only" htmlFor="ai-answer">
                Your answer
              </label>
              <input
                id="ai-answer"
                type="text"
                maxLength={300}
                value={answer}
                placeholder="Or type your answer"
                onChange={(e) => dispatch({ type: 'ai/answer', answer: e.target.value })}
              />
              <button
                type="button"
                className="secondary"
                disabled={!answer.trim() || !!busy}
                onClick={() => void clarify(null)}
              >
                Send
              </button>
            </div>
          )}
        </div>
      )}

      {workflow?.status === 'failed' && (
        <div className="failure" role="alert">
          <p className="error">{workflow.error?.message ?? 'Planning failed.'}</p>
          <div className="button-row">
            {workflow.canRetry && (
              <button type="button" className="primary" disabled={!!busy} onClick={retry}>
                {busy === 'retry' ? 'Retrying…' : 'Retry from where it stopped'}
              </button>
            )}
          </div>
        </div>
      )}

      {workflow?.status === 'awaiting_confirmation' && workflow.plan && superseded && (
        <div className="transfer-offer" role="status" data-testid="ai-superseded">
          <p>
            You changed this trip in <strong>Plan it myself</strong>. That edited version is your
            current trip; the AI plan below is shown for reference only and cannot be started or
            saved.
          </p>
          <div className="button-row">
            <button
              type="button"
              className="primary"
              onClick={() => dispatch({ type: 'mode', mode: 'manual' })}
            >
              Go to my edited trip
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                const handOver = aiHandOver(state.ai);
                if (
                  handOver &&
                  window.confirm('Restore the AI plan? This replaces the changes you made.')
                ) {
                  dispatch({ type: 'transfer/apply', ...handOver });
                  dispatch({ type: 'mode', mode: 'ai' });
                }
              }}
            >
              Restore the AI plan
            </button>
          </div>
        </div>
      )}

      {workflow?.status === 'awaiting_confirmation' && workflow.plan && superseded && (
        <PlanSummary plan={workflow.plan} />
      )}

      {workflow?.status === 'awaiting_confirmation' && workflow.plan && !superseded && (
        <>
          <PlanSummary plan={workflow.plan} />
          <RouteChoice
            plan={workflow.plan}
            workflowId={workflow.id}
            onPlan={(plan) => dispatch({ type: 'ai/patchPlan', plan: plan as AgentTripPlan })}
          />
          <AgentDetails plan={workflow.plan} busy={!!busy} onAdjust={(body) => void adjust(body)} />
          <PlanActions
            ctx={ctx}
            workflowId={workflow.id}
            blocked={!!busy || workflow.plan.agent.feasibility.status === 'infeasible'}
            name={state.ai.name}
            onName={(name) => dispatch({ type: 'ai/name', name })}
          />
        </>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {limited && (
        <p className="field-hint" data-testid="ai-limited">
          Your request is kept, so you can send it again later. Planning by hand still works now:{' '}
          <button
            type="button"
            className="link"
            onClick={() => dispatch({ type: 'mode', mode: 'manual' })}
          >
            Plan it myself
          </button>
        </p>
      )}

      {workflow && !processing && (
        <div className="button-row">
          {(workflow.status === 'failed' || workflow.status === 'awaiting_clarification') &&
            workflow.manualAvailable && (
              <button
                type="button"
                className="secondary"
                data-testid="manual-fallback"
                onClick={() =>
                  dispatch({
                    type: 'transfer',
                    workflowId: workflow.id,
                    prefill: hasContent(workflow.fallback)
                      ? workflow.fallback
                      : {
                          origin: null,
                          destination: null,
                          stops: [],
                          avoidTolls: null,
                          avoidHighways: null,
                        },
                  })
                }
              >
                Plan it myself
              </button>
            )}
          {(workflow.status === 'failed' || workflow.status === 'awaiting_clarification') &&
            !workflow.manualAvailable && (
              <p className="muted small">
                Manual planning is not available right now either, because the map service limit for
                today has been reached or the service is unavailable.
              </p>
            )}
          <button type="button" className="link" onClick={reset}>
            Start over
          </button>
        </div>
      )}
    </section>
  );
}

/** A failed step the planner worked around is shown muted, not as an error. */
function stepClass(s: WorkflowView['steps'][number], w: WorkflowView) {
  if (s.status !== 'failed') return s.status;
  return s.recovered && w.status !== 'failed' ? 'recovered' : 'failed';
}

function Steps({ workflow }: { workflow: WorkflowView }) {
  if (workflow.steps.length === 0) return null;
  const hasEstimate = workflow.steps.some(
    (s) => s.tool === 'compute_route' && s.status === 'completed',
  );
  return (
    <>
      <ol className="steps" aria-label="Planning steps">
        {workflow.steps.map((s) => (
          <li key={s.n} className={`step step--${stepClass(s, workflow)}`}>
            <span className="step__icon" aria-hidden="true">
              {s.status === 'completed'
                ? '✓'
                : s.status === 'failed'
                  ? s.recovered
                    ? '↻'
                    : '✕'
                  : '…'}
            </span>
            <span>
              <strong>{TOOL_NAMES[s.tool] ?? 'Step'}</strong> {s.summary}
              {s.reused && <span className="muted small"> (reused)</span>}
            </span>
          </li>
        ))}
      </ol>
      {hasEstimate && workflow.status === 'awaiting_confirmation' && (
        <p className="muted small">
          The first route is a direct estimate made before choosing stops. The final route includes
          every stop, so its distance and time can be different.
        </p>
      )}
    </>
  );
}

/** Plain words for an applied preference, e.g. "Avoiding tolls", "Stops of 20 min". */
const FUEL_NAMES: Record<string, string> = {
  regular: 'regular gasoline',
  premium: 'premium gasoline',
  diesel: 'diesel',
  electric: 'electric',
  gasoline: 'gasoline',
};

const UNUSED_REASONS: Record<string, string> = {
  no_fuel_stop: 'this trip has no fuel or charging stop',
  no_stops: 'this trip has no stops',
  your_times: 'you gave a time for every stop',
};

/** One applied preference, saying plainly where it came from (R05). */
export function describeApplied(p: {
  key: string;
  value: unknown;
  source: 'request' | 'saved';
  overrides?: unknown;
}): string {
  const what = describePreference(p.key, p.value);
  if (p.source === 'saved') return `${what} (saved preference)`;
  if (p.overrides === undefined) return `${what} (your request)`;
  return `${what} — your request for this trip; your saved setting “${describePreference(p.key, p.overrides)}” is unchanged`;
}

function describePreference(key: string, value: unknown): string {
  switch (key) {
    case 'avoid_tolls':
      return value ? 'Avoiding tolls' : 'Tolls allowed';
    case 'avoid_highways':
      return value ? 'Avoiding highways' : 'Highways allowed';
    case 'preferred_stop_duration_minutes':
      return `Stops of ${String(value)} min where you gave no time`;
    case 'preferred_fuel_type':
      return `Fuel type: ${FUEL_NAMES[String(value)] ?? String(value)}`;
    default:
      return key;
  }
}

function describeAlternative(a: Alternative): string {
  switch (a.kind) {
    case 'skip_stop':
      return `Skip “${a.label}” (saves ${a.savesStopMinutes} min)`;
    case 'shorten_stops':
      return `Shorten every stop to 5 min (saves ${a.savesStopMinutes} min)`;
    case 'later_deadline':
      return `Arrive by ${formatClock(a.suggested)} instead`;
  }
}

function AgentDetails({
  plan,
  busy,
  onAdjust,
}: {
  plan: AgentTripPlan;
  busy: boolean;
  onAdjust: (body: object) => void;
}) {
  const { feasibility: f, assumptions, appliedPreferences, notes, deadline } = plan.agent;
  const unused = plan.agent.unusedPreferences ?? [];
  return (
    <div className="agent-details">
      {deadline && deadline.kind !== 'clock' && (
        <p className="muted small" data-testid="deadline-basis">
          {deadline.kind === 'relative'
            ? `You asked to arrive within ${deadline.minutes} min. This assumes you leave now, so the arrival time is worked out again whenever the plan is recalculated before you set off.`
            : `You asked for a trip of at most ${deadline.minutes} min, counted from when you leave (driving plus stops).`}
        </p>
      )}
      {f.status === 'feasible' && (
        <p className="ok">
          On time: arrives {spareText(f.spareMinutes)} ({formatClock(f.deadline)}).
        </p>
      )}
      {f.status === 'infeasible' && (
        <div className="conflict" role="alert">
          <p>
            <strong>This plan misses your arrival time.</strong> You asked to arrive by{' '}
            {formatClock(f.deadline)}, but the estimated arrival is {formatClock(plan.totals.eta)} (
            {f.shortByMinutes} min late). Choose what to change:
          </p>
          <div className="alternatives">
            {f.alternatives.map((a, i) => (
              <button
                key={i}
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() =>
                  onAdjust(
                    a.kind === 'skip_stop'
                      ? { action: 'skip_stop', stopIndex: a.stopIndex }
                      : { action: a.kind },
                  )
                }
              >
                {describeAlternative(a)}
              </button>
            ))}
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => onAdjust({ action: 'remove_deadline' })}
            >
              Ignore the arrival time
            </button>
          </div>
        </div>
      )}
      {appliedPreferences.length > 0 && (
        <p className="small">
          Preferences used: {appliedPreferences.map(describeApplied).join('; ')}
        </p>
      )}
      {unused.length > 0 && (
        <p className="small muted" data-testid="prefs-unused">
          Saved but not used for this trip:{' '}
          {unused
            .map((u) => `${describePreference(u.key, u.value)} (${UNUSED_REASONS[u.reason] ?? ''})`)
            .join('; ')}
        </p>
      )}
      {assumptions.length > 0 && (
        <div className="assumptions">
          <h4>Assumptions</h4>
          <ul>
            {assumptions.map((a, i) => (
              <li key={i}>{a}</li>
            ))}
          </ul>
        </div>
      )}
      {notes.map((n, i) => (
        <p key={i} className="muted small">
          {n}
        </p>
      ))}
    </div>
  );
}
