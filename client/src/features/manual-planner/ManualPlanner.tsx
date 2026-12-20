import { useEffect, useState } from 'react';
import {
  ApiError,
  apiPost,
  STOP_CATEGORIES,
  type PlanResponse,
  type StopCategory,
  type Trip,
  type TripPlan,
  type WorkflowView,
} from '../../api/client';
import { CATEGORY_LABELS, formatClock, formatDuration, formatKm } from '../../lib/format';
import type { LocationState } from '../location/useCurrentLocation';
import { PlaceInput, type PickedPlace } from './PlaceInput';

const MAX_STOPS = 5;

interface StopDraft {
  key: string;
  place: PickedPlace | null;
  category: StopCategory;
  minutes: string;
}

interface Props {
  location: { state: LocationState; request: () => void };
  onPlan: (plan: TripPlan | null) => void;
  onSaved: (trip: Trip) => void;
  /** What the AI planner had already verified, when falling back to manual planning (DEC-21). */
  prefill?: WorkflowView['fallback'];
}

const newStop = (): StopDraft => ({
  key: crypto.randomUUID(),
  place: null,
  category: 'other',
  minutes: '',
});

/**
 * Manual trip planner (FR-04, FR-09, FR-10, FR-11). Also the fallback when AI
 * planning fails (DEC-21). Stops are routed in the order shown; the user can
 * reorder them and plan again before confirming.
 */
export function ManualPlanner({ location, onPlan, onSaved, prefill }: Props) {
  const [originMode, setOriginMode] = useState<'current' | 'place'>('current');
  const [origin, setOrigin] = useState<PickedPlace | null>(null);
  const [destination, setDestination] = useState<PickedPlace | null>(prefill?.destination ?? null);
  const [stops, setStops] = useState<StopDraft[]>(
    () =>
      prefill?.stops.map((s) => ({
        key: crypto.randomUUID(),
        place: {
          placeId: s.placeId,
          label: s.label,
          displayName: s.displayName,
          secondaryText: s.secondaryText,
        },
        category: s.category,
        minutes: s.minutes ? String(s.minutes) : '',
      })) ?? [],
  );
  const [avoidTolls, setAvoidTolls] = useState(false);
  const [avoidHighways, setAvoidHighways] = useState(false);
  const [result, setResult] = useState<PlanResponse | null>(null);
  const [busy, setBusy] = useState<'planning' | 'saving' | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  // If location fails, switch to typing a starting point (FR-04).
  useEffect(() => {
    if (locationFailed) setOriginMode('place');
  }, [locationFailed]);

  // Any change to the inputs makes the previous plan out of date.
  useEffect(() => {
    setResult(null);
    onPlan(null);
  }, [originMode, origin, destination, stops, avoidTolls, avoidHighways, gps, onPlan]);

  const stopMinutesValid = stops.every(
    (s) => s.minutes === '' || (/^\d+$/.test(s.minutes) && +s.minutes >= 1 && +s.minutes <= 240),
  );
  const originReady = originMode === 'current' ? gps !== null : origin !== null;
  const canPlan =
    originReady && destination !== null && stops.every((s) => s.place) && stopMinutesValid && !busy;

  function updateStop(key: string, patch: Partial<StopDraft>) {
    setStops((list) => list.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }
  function moveStop(index: number, delta: -1 | 1) {
    setStops((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(index + delta, 0, item!);
      return next;
    });
  }

  async function plan() {
    if (!canPlan || !destination) return;
    setBusy('planning');
    setError(null);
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
      };
      const res = await apiPost<PlanResponse>('/trips/plan/manual', body);
      setResult(res);
      onPlan(res.plan);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Planning failed. Please try again.');
    } finally {
      setBusy(null);
    }
  }

  async function confirm() {
    if (!result) return;
    setBusy('saving');
    setError(null);
    try {
      const res = await apiPost<{ trip: Trip }>('/trips', { workflowId: result.workflowId });
      onSaved(res.trip);
    } catch (e) {
      setError(
        e instanceof ApiError ? e.message : 'The trip could not be saved. Please try again.',
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="planner" aria-labelledby="planner-title">
      <h2 id="planner-title">Plan a trip</h2>
      {prefill && (prefill.destination || prefill.stops.length > 0) && (
        <p className="field-hint">
          Filled in with what the AI planner had already found. Check it and complete the rest.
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
              setOriginMode('current');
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
            onClick={() => setOriginMode('place')}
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
            onChange={setOrigin}
            bias={searchBias}
            resolveArea
            placeholder="Search for a place or address"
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
                  onClick={() => setStops((list) => list.filter((x) => x.key !== s.key))}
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
          onClick={() => setStops((list) => [...list, newStop()])}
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
          onChange={setDestination}
          bias={searchBias}
          resolveArea={needArea}
          placeholder="Where are you going?"
        />
      </fieldset>

      <fieldset className="options">
        <legend>Route options</legend>
        <label>
          <input
            type="checkbox"
            checked={avoidTolls}
            onChange={(e) => setAvoidTolls(e.target.checked)}
          />
          Avoid tolls
        </label>
        <label>
          <input
            type="checkbox"
            checked={avoidHighways}
            onChange={(e) => setAvoidHighways(e.target.checked)}
          />
          Avoid highways
        </label>
      </fieldset>

      <button type="button" className="primary" disabled={!canPlan} onClick={plan}>
        {busy === 'planning' ? 'Planning route…' : result ? 'Plan again' : 'Plan route'}
      </button>

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      {result && <PlanSummary plan={result.plan} />}

      {result && (
        <div className="confirm">
          <p className="muted">
            Nothing is saved until you confirm. You can still change or reorder the stops and plan
            again.
          </p>
          <button type="button" className="primary" disabled={busy !== null} onClick={confirm}>
            {busy === 'saving' ? 'Saving…' : 'Confirm and save trip'}
          </button>
        </div>
      )}
    </section>
  );
}

function pickedToRef(p: PickedPlace) {
  return { placeId: p.placeId, label: p.label, displayName: p.displayName.slice(0, 200) };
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
                  ` · then ${to.durationMinutes} min stop (${to.durationSource === 'user' ? 'your time' : 'estimated'})`}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
