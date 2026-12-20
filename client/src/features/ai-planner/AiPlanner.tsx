import { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  apiGet,
  apiPost,
  type AgentTripPlan,
  type Alternative,
  type Trip,
  type TripPlan,
  type WorkflowView,
} from '../../api/client';
import { formatClock } from '../../lib/format';
import type { LocationState } from '../location/useCurrentLocation';
import { PlanSummary } from '../manual-planner/ManualPlanner';

const POLL_MS = 600;
const MAX_TEXT = 1000;

const TOOL_NAMES: Record<string, string> = {
  geocode_place: 'Find place',
  search_nearby_places: 'Search stops',
  compute_route: 'Route',
  estimate_stop_duration: 'Stop time',
  save_trip: 'Check plan',
  model_reply: 'Assistant reply',
};

interface Props {
  location: { state: LocationState; request: () => void };
  onPlan: (plan: TripPlan | null) => void;
  onSaved: (trip: Trip) => void;
  onManual: (fallback: WorkflowView['fallback']) => void;
}

/**
 * AI trip planning (Capability A). The user describes the trip in their own
 * words; the backend agent looks places up, routes, and proposes a plan that
 * the user must confirm. Progress is shown step by step.
 */
export function AiPlanner({ location, onPlan, onSaved, onManual }: Props) {
  const [text, setText] = useState('');
  const [workflow, setWorkflow] = useState<WorkflowView | null>(null);
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  const loc = location.state;
  const gps = loc.status === 'ready' ? loc.position : null;
  const processing = workflow?.status === 'processing';

  // Follow the background run until it stops.
  useEffect(() => {
    if (!workflow || workflow.status !== 'processing') return;
    pollRef.current = window.setTimeout(async () => {
      try {
        const r = await apiGet<{ workflow: WorkflowView }>(`/workflows/${workflow.id}`);
        setWorkflow(r.workflow);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : 'Lost contact with the server.');
        setWorkflow((w) => (w ? { ...w, status: 'failed' } : w));
      }
    }, POLL_MS);
    return () => {
      if (pollRef.current) window.clearTimeout(pollRef.current);
    };
  }, [workflow]);

  // The map shows the proposed plan.
  useEffect(() => {
    onPlan(workflow?.status === 'awaiting_confirmation' ? workflow.plan : null);
  }, [workflow, onPlan]);

  async function act<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
    setBusy(label);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Please try again.');
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function refresh(id: string) {
    const r = await apiGet<{ workflow: WorkflowView }>(`/workflows/${id}`);
    setWorkflow(r.workflow);
  }

  const start = () =>
    act('start', async () => {
      const r = await apiPost<{ workflowId: string }>('/trips/plan', {
        text: text.trim(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        location: gps,
      });
      setAnswer('');
      await refresh(r.workflowId);
    });

  const clarify = (candidateRef: string | null) =>
    act('clarify', async () => {
      await apiPost(`/workflows/${workflow!.id}/clarify`, {
        answer: candidateRef ? null : answer.trim(),
        candidateRef,
        location: gps,
      });
      setAnswer('');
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
      setWorkflow((w) => (w ? { ...w, plan: r.plan } : w));
    });

  const confirm = () =>
    act('confirm', async () => {
      const r = await apiPost<{ trip: Trip }>('/trips', { workflowId: workflow!.id });
      onSaved(r.trip);
    });

  function reset() {
    setWorkflow(null);
    setError(null);
  }

  const canStart = text.trim().length >= 3 && text.length <= MAX_TEXT && !busy && !processing;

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
            onChange={(e) => setText(e.target.value)}
            placeholder="e.g. Drive me to Avalon Mall, stop for gas and then coffee on the way. I need to be there by 5:30 pm."
          />
          <p className="field-hint">
            {gps
              ? 'Starting from your current location unless you name another start.'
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
            {busy === 'start' ? 'Starting…' : 'Plan with AI'}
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
                onChange={(e) => setAnswer(e.target.value)}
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

      {workflow?.status === 'awaiting_confirmation' && workflow.plan && (
        <>
          <PlanSummary plan={workflow.plan} />
          <AgentDetails plan={workflow.plan} busy={!!busy} onAdjust={(body) => void adjust(body)} />
          <div className="confirm">
            <p className="muted">Nothing is saved until you confirm.</p>
            <button
              type="button"
              className="primary"
              disabled={!!busy || workflow.plan.agent.feasibility.status === 'infeasible'}
              onClick={confirm}
            >
              {busy === 'confirm' ? 'Saving…' : 'Confirm and save trip'}
            </button>
          </div>
        </>
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {workflow && !processing && (
        <div className="button-row">
          {(workflow.status === 'failed' || workflow.status === 'awaiting_clarification') &&
            workflow.manualAvailable && (
              <button
                type="button"
                className="secondary"
                onClick={() => onManual(workflow.fallback)}
              >
                Plan it myself
              </button>
            )}
          <button type="button" className="link" onClick={reset}>
            Start over
          </button>
        </div>
      )}
    </section>
  );
}

function Steps({ workflow }: { workflow: WorkflowView }) {
  if (workflow.steps.length === 0) return null;
  return (
    <ol className="steps" aria-label="Planning steps">
      {workflow.steps.map((s) => (
        <li key={s.n} className={`step step--${s.status}`}>
          <span className="step__icon" aria-hidden="true">
            {s.status === 'completed' ? '✓' : s.status === 'failed' ? '✕' : '…'}
          </span>
          <span>
            <strong>{TOOL_NAMES[s.tool] ?? 'Step'}</strong> {s.summary}
            {s.reused && <span className="muted small"> (reused)</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

const PREF_NAMES: Record<string, string> = {
  avoid_tolls: 'Avoid tolls',
  avoid_highways: 'Avoid highways',
  preferred_stop_duration_minutes: 'Preferred stop time',
  preferred_fuel_type: 'Fuel type',
};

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
  const { feasibility: f, assumptions, appliedPreferences, notes } = plan.agent;
  return (
    <div className="agent-details">
      {f.status === 'feasible' && (
        <p className="ok">
          Arrives before {formatClock(f.deadline)} with {f.spareMinutes} min to spare.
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
          Route options:{' '}
          {appliedPreferences
            .map(
              (p) =>
                `${PREF_NAMES[p.key] ?? p.key}: ${String(p.value)} (${p.source === 'request' ? 'from your request' : 'saved preference'}${p.overrides !== undefined ? ', replacing your saved setting for this trip' : ''})`,
            )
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
