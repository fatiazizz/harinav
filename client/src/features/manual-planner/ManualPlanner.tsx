import { useEffect, useState } from 'react';
import {
  ApiError,
  apiPost,
  STOP_CATEGORIES,
  type AgentTripPlan,
  type PlanResponse,
  type SavedPlace,
  type StopCategory,
  type TripPlan,
} from '../../api/client';
import {
  CATEGORY_LABELS,
  formatClock,
  formatDuration,
  formatKm,
  spareText,
} from '../../lib/format';
import type { LocationState } from '../location/useCurrentLocation';
import { PlanActions, RouteChoice, type PlanContext } from '../planning/PlanActions';
import {
  aiHandOver,
  deadlineFromDraft,
  newStop,
  usePlanner,
  type ManualPatch,
  type StopDraft,
} from '../planning/plannerStore';
import { PlaceInput, type PickedPlace } from './PlaceInput';

const MAX_STOPS = 5;

interface Props {
  location: { state: LocationState; request: () => void };
  ctx: PlanContext;
  /** E03: the signed-in user's saved places, offered in every place field. */
  savedPlaces: SavedPlace[];
}

/**
 * Manual trip planner (FR-04, FR-09, FR-10, FR-11). Also the fallback when AI
 * planning fails (DEC-21). Stops are routed in the order shown; the user can
 * reorder them and plan again before confirming. The draft lives in the shared
 * planner store, so switching tabs keeps it.
 */
export function ManualPlanner({ location, ctx, savedPlaces }: Props) {
  const { state, dispatch } = usePlanner();
  const draft = state.manual;
  const { originMode, origin, destination, stops, avoidTolls, avoidHighways, result } = draft;
  const [busy, setBusy] = useState<'planning' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const edit = (patch: ManualPatch) => dispatch({ type: 'manual/edit', patch });
  const aiPlan = aiHandOver(state.ai);

  const loc = location.state;
  const gps = loc.status === 'ready' ? loc.position : null;
  // Geographic context for ranking suggestions (UAT-001), separate from the trip
  // origin: a manually chosen starting point's area, else the user's current
  // location (if permitted right now), else the area of any place already picked.
  const pickedArea = destination?.area ?? stops.find((s) => s.place?.area)?.place?.area ?? null;
  const searchBias =
    (originMode === 'place' ? origin?.area : undefined) ?? gps ?? pickedArea ?? null;
  // Look up an area only when it adds context: always for a manual starting point,
  // otherwise only while nothing else is known.
  const needArea = searchBias === null;
  const locationFailed =
    loc.status === 'denied' || loc.status === 'unavailable' || loc.status === 'unsupported';

  // If location fails, switch to typing a starting point (FR-04). The app made
  // this change, not the user, so it does not count as an edit.
  useEffect(() => {
    if (locationFailed && originMode === 'current') {
      dispatch({ type: 'manual/auto', patch: { originMode: 'place' } });
    }
  }, [locationFailed, originMode, dispatch]);

  // A plan from "my current location" is out of date once the position changes
  // or is no longer available (permission revoked).
  const planned = draft.plannedFrom;
  useEffect(() => {
    if (!result || originMode !== 'current') return;
    if (!gps || !planned || gps.lat !== planned.lat || gps.lng !== planned.lng) {
      dispatch({ type: 'manual/invalidate' });
    }
  }, [gps, planned, result, originMode, dispatch]);

  const stopMinutesValid = stops.every(
    (s) => s.minutes === '' || (/^\d+$/.test(s.minutes) && +s.minutes >= 1 && +s.minutes <= 240),
  );
  const originReady = originMode === 'current' ? gps !== null : origin !== null;
  const deadline = deadlineFromDraft(draft);
  const canPlan =
    originReady &&
    destination !== null &&
    stops.every((s) => s.place) &&
    stopMinutesValid &&
    deadline !== undefined &&
    !busy;
  const isEmpty =
    !origin &&
    !destination &&
    stops.length === 0 &&
    !avoidTolls &&
    !avoidHighways &&
    draft.deadlineKind === 'none';

  function updateStop(key: string, patch: Partial<StopDraft>) {
    edit({ stops: stops.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  }
  function moveStop(index: number, delta: -1 | 1) {
    const next = [...stops];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item!);
    edit({ stops: next });
  }

  async function plan() {
    if (!canPlan || !destination) return;
    setBusy('planning');
    setError(null);
    const from = originMode === 'current' ? gps : null;
    try {
      const body = {
        origin:
          originMode === 'current' && gps
            ? { kind: 'current_location', lat: gps.lat, lng: gps.lng }
            : { kind: 'place', ...pickedToRef(origin!) },
        destination: pickedToRef(destination),
        stops: stops.map((s) => ({
          ...pickedToRef(s.place!),
          category: s.category,
          ...(s.minutes ? { durationMinutes: Number(s.minutes) } : {}),
        })),
        avoidTolls,
        avoidHighways,
        deadline: deadline ?? null,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      };
      const res = await apiPost<PlanResponse>('/trips/plan/manual', body);
      dispatch({ type: 'manual/result', result: res, plannedFrom: from });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Planning failed. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="planner" aria-labelledby="planner-title">
      <h2 id="planner-title">Plan a trip</h2>
      {state.pendingTransfer && (
        <div className="transfer-offer" role="status">
          <p>
            The AI planner has a trip you could copy here, but you have already changed this form.
            Replace your changes with the AI plan?
          </p>
          <div className="button-row">
            <button
              type="button"
              className="secondary"
              onClick={() => dispatch({ type: 'transfer/accept' })}
            >
              Replace with the AI plan
            </button>
            <button
              type="button"
              className="link"
              onClick={() => dispatch({ type: 'transfer/decline' })}
            >
              Keep my changes
            </button>
          </div>
        </div>
      )}
      {!state.pendingTransfer && draft.edited && aiPlan && (
        <p className="field-hint">
          <button
            type="button"
            className="link"
            onClick={() =>
              dispatch({
                type: 'transfer/apply',
                workflowId: aiPlan.workflowId,
                prefill: aiPlan.prefill,
              })
            }
          >
            Use the AI plan again
          </button>{' '}
          (replaces your changes)
        </p>
      )}
      {draft.sourceKey && !draft.edited && (
        <p className="field-hint" data-testid="ai-prefill-note">
          Filled in with the trip from the AI planner. Check it, change anything you like, then plan
          the route. Nothing is saved until you confirm.
        </p>
      )}

      <fieldset className="origin">
        <legend>Start</legend>
        <div className="segmented" role="radiogroup" aria-label="Starting point">
          <button
            type="button"
            role="radio"
            aria-checked={originMode === 'current'}
            className={originMode === 'current' ? 'on' : ''}
            onClick={() => {
              edit({ originMode: 'current' });
              if (loc.status === 'idle') location.request();
            }}
          >
            My current location
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={originMode === 'place'}
            className={originMode === 'place' ? 'on' : ''}
            onClick={() => edit({ originMode: 'place' })}
          >
            Choose a place
          </button>
        </div>

        {originMode === 'current' && (
          <div className="location-status" aria-live="polite">
            {loc.status === 'idle' && (
              <button type="button" className="link" onClick={location.request}>
                Use my location
              </button>
            )}
            {loc.status === 'locating' && <span>Finding your location…</span>}
            {loc.status === 'ready' && (
              <span>
                Location found (accuracy about {Math.round(loc.accuracyM)} m).{' '}
                <button type="button" className="link" onClick={location.request}>
                  Refresh
                </button>
              </span>
            )}
          </div>
        )}
        {locationFailed && (
          <p className="field-hint field-hint--warn" role="alert">
            {loc.message}
          </p>
        )}
        {originMode === 'place' && (
          <PlaceInput
            label="Starting point"
            value={origin}
            onChange={(o) => edit({ origin: o })}
            bias={searchBias}
            resolveArea
            placeholder="Search for a place or address"
            savedPlaces={savedPlaces}
          />
        )}
      </fieldset>

      <fieldset>
        <legend>
          Stops on the way{' '}
          <span className="muted">
            ({stops.length} of {MAX_STOPS}, in this order)
          </span>
        </legend>
        {stops.map((s, i) => (
          <div className="stop-row" key={s.key}>
            <PlaceInput
              label={`Stop ${i + 1}`}
              value={s.place}
              onChange={(place) => updateStop(s.key, { place })}
              bias={searchBias}
              resolveArea={needArea}
              placeholder="e.g. a coffee shop or pharmacy"
              savedPlaces={savedPlaces}
            />
            <div className="stop-row__details">
              <label>
                Type
                <select
                  value={s.category}
                  onChange={(e) => updateStop(s.key, { category: e.target.value as StopCategory })}
                >
                  {STOP_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Minutes
                <input
                  type="text"
                  inputMode="numeric"
                  value={s.minutes}
                  placeholder="auto"
                  aria-invalid={s.minutes !== '' && !/^\d+$/.test(s.minutes)}
                  onChange={(e) => updateStop(s.key, { minutes: e.target.value.trim() })}
                  size={4}
                />
              </label>
              <div className="stop-row__actions">
                <button
                  type="button"
                  aria-label={`Move stop ${i + 1} up`}
                  disabled={i === 0}
                  onClick={() => moveStop(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  aria-label={`Move stop ${i + 1} down`}
                  disabled={i === stops.length - 1}
                  onClick={() => moveStop(i, 1)}
                >
                  ↓
                </button>
                <button
                  type="button"
                  aria-label={`Remove stop ${i + 1}`}
                  onClick={() => edit({ stops: stops.filter((x) => x.key !== s.key) })}
                >
                  ✕
                </button>
              </div>
            </div>
          </div>
        ))}
        {!stopMinutesValid && (
          <p className="field-hint field-hint--warn">
            Stop minutes must be a whole number from 1 to 240.
          </p>
        )}
        <button
          type="button"
          className="secondary"
          disabled={stops.length >= MAX_STOPS}
          onClick={() => edit({ stops: [...stops, newStop()] })}
        >
          + Add a stop
        </button>
        {stops.length >= MAX_STOPS && (
          <p className="field-hint">A trip can have at most {MAX_STOPS} stops.</p>
        )}
      </fieldset>

      <fieldset className="destination">
        <PlaceInput
          label="Destination"
          value={destination}
          onChange={(d) => edit({ destination: d })}
          bias={searchBias}
          resolveArea={needArea}
          placeholder="Where are you going?"
          savedPlaces={savedPlaces}
        />
      </fieldset>

      <fieldset className="options">
        <legend>Route options</legend>
        <label>
          <input
            type="checkbox"
            checked={avoidTolls}
            onChange={(e) => edit({ avoidTolls: e.target.checked })}
          />
          Avoid tolls
        </label>
        <label>
          <input
            type="checkbox"
            checked={avoidHighways}
            onChange={(e) => edit({ avoidHighways: e.target.checked })}
          />
          Avoid highways
        </label>
      </fieldset>

      <DeadlineFields />

      {!result && draft.needsReplan && (
        <p className="field-hint" role="status" data-testid="needs-replan">
          You changed the trip, so the earlier route no longer applies. Plan the route again to
          check the times before you start or save it.
        </p>
      )}
      <div className="button-row">
        <button type="button" className="primary" disabled={!canPlan} onClick={plan}>
          {busy === 'planning' ? 'Planning route…' : result ? 'Plan again' : 'Plan route'}
        </button>
        {!isEmpty && (
          <button
            type="button"
            className="link"
            disabled={!!busy}
            onClick={() => {
              setError(null);
              dispatch({ type: 'manual/reset' });
            }}
          >
            Clear form
          </button>
        )}
      </div>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {result && <PlanSummary plan={result.plan} />}
      {result && (
        <RouteChoice
          plan={result.plan}
          workflowId={result.workflowId}
          onPlan={(plan) => dispatch({ type: 'manual/patchPlan', plan })}
        />
      )}
      {result && <DeadlineCheck plan={result.plan} />}
      {result && (
        <PlanActions
          ctx={ctx}
          workflowId={result.workflowId}
          blocked={busy !== null || result.plan.feasibility?.status === 'infeasible'}
          name={draft.name}
          onName={(name) => dispatch({ type: 'manual/name', name })}
        />
      )}
    </section>
  );
}

function pickedToRef(p: PickedPlace) {
  return {
    placeId: p.placeId,
    label: p.label,
    displayName: p.displayName.slice(0, 200),
    ...(p.labelSource ? { labelSource: p.labelSource } : {}),
  };
}

export function PlanSummary({ plan }: { plan: TripPlan }) {
  const { totals } = plan;
  return (
    <div className="summary" aria-live="polite">
      <h3>Route summary</h3>
      <dl className="totals">
        <div>
          <dt>Distance</dt>
          <dd>{formatKm(totals.distanceMeters)}</dd>
        </div>
        <div>
          <dt>Driving</dt>
          <dd>{formatDuration(totals.drivingSeconds)}</dd>
        </div>
        <div>
          <dt>Stops</dt>
          <dd>{totals.stopMinutes} min</dd>
        </div>
        <div>
          <dt>Total</dt>
          <dd>{formatDuration(totals.totalSeconds)}</dd>
        </div>
        <div>
          <dt>Estimated arrival</dt>
          <dd>{formatClock(totals.eta)}</dd>
        </div>
      </dl>
      <p className="muted small">
        Estimates from Google Maps, leaving now.{' '}
        {plan.trafficAware
          ? 'Driving times include current traffic.'
          : 'Live traffic was not available, so driving times do not include traffic.'}
        {plan.options.avoidTolls && ' Avoiding tolls.'}
        {plan.options.avoidHighways && ' Avoiding highways.'}
      </p>
      <ol className="legs">
        {plan.points.slice(0, -1).map((from, i) => {
          const to = plan.points[i + 1]!;
          const leg = plan.legs[i]!;
          return (
            <li key={i}>
              <span>
                {from.displayName ?? from.label} → {to.displayName ?? to.label}
              </span>
              <span className="muted">
                {formatKm(leg.distanceMeters)} · {formatDuration(leg.durationSeconds)}
                {to.kind === 'stop' &&
                  ` · then ${to.durationMinutes} min stop (${to.durationSource === 'user' ? 'your time' : to.durationSource === 'preference' ? 'your saved preference' : 'estimated'})`}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** R02: an arrival time or trip-length limit, with the same meaning as in the AI planner. */
function DeadlineFields() {
  const { state, dispatch } = usePlanner();
  const d = state.manual;
  const edit = (patch: ManualPatch) => dispatch({ type: 'manual/edit', patch });
  const invalid = deadlineFromDraft(d) === undefined;
  return (
    <fieldset className="deadline" data-testid="deadline-fields">
      <legend>Arrival time (optional)</legend>
      <label>
        <span className="sr-only">Kind of time limit</span>
        <select
          value={d.deadlineKind}
          onChange={(e) => edit({ deadlineKind: e.target.value as typeof d.deadlineKind })}
        >
          <option value="none">No time limit</option>
          <option value="clock">Arrive by a time</option>
          <option value="relative">Arrive within … minutes</option>
          <option value="duration">Trip takes at most … minutes</option>
        </select>
      </label>
      {d.deadlineKind === 'clock' && (
        <>
          <label>
            Time
            <input
              type="time"
              value={d.deadlineTime}
              onChange={(e) => edit({ deadlineTime: e.target.value })}
            />
          </label>
          <label>
            Day
            <select
              value={d.deadlineDay}
              onChange={(e) => edit({ deadlineDay: e.target.value as 'today' | 'tomorrow' })}
            >
              <option value="today">Today</option>
              <option value="tomorrow">Tomorrow</option>
            </select>
          </label>
        </>
      )}
      {(d.deadlineKind === 'relative' || d.deadlineKind === 'duration') && (
        <label>
          Minutes
          <input
            type="text"
            inputMode="numeric"
            size={5}
            value={d.deadlineMinutes}
            aria-invalid={invalid}
            onChange={(e) => edit({ deadlineMinutes: e.target.value.trim() })}
          />
        </label>
      )}
      {d.deadlineKind === 'relative' && (
        <p className="field-hint">Counted from now: it assumes you leave now.</p>
      )}
      {d.deadlineKind === 'duration' && (
        <p className="field-hint">Driving plus stops, counted from when you leave.</p>
      )}
      {invalid && (
        <p className="field-hint field-hint--warn">
          {d.deadlineKind === 'clock' ? 'Choose a time.' : 'Enter whole minutes from 1 to 1440.'}
        </p>
      )}
    </fieldset>
  );
}

/** The deadline check of a manual plan (the AI planner shows its own, with options). */
function DeadlineCheck({ plan }: { plan: TripPlan }) {
  const f = plan.feasibility;
  if (!f || f.status === 'no_deadline' || (plan as AgentTripPlan).agent) return null;
  return f.status === 'feasible' ? (
    <p className="ok" data-testid="deadline-check">
      On time: arrives {spareText(f.spareMinutes)} ({formatClock(f.deadline)}).
    </p>
  ) : (
    <div className="conflict" role="alert" data-testid="deadline-check">
      <p>
        <strong>This plan misses your arrival time.</strong> You asked to arrive by{' '}
        {formatClock(f.deadline)}, but the estimated arrival is {formatClock(plan.totals.eta)} (
        {f.shortByMinutes} min late). Remove or shorten a stop, choose a later time, or remove the
        time limit, then plan again.
      </p>
    </div>
  );
}
