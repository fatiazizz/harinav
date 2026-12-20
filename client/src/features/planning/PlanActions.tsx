import { useState } from 'react';
import { ApiError, apiPost, type NavigationView, type Trip, type TripPlan } from '../../api/client';
import { formatDuration, formatKm } from '../../lib/format';
import { readFix } from '../navigation/NavigationPanel';

export const TRIP_NAME_MAX = 60;

/** What the planners need to know about the rest of the app. */
export interface PlanContext {
  /** A trip is being navigated now: a second one cannot start (one active trip). */
  navigating: boolean;
  returnToNavigation: () => void;
  onNavigate: (view: NavigationView) => void;
  onSaved: (trip: Trip) => void;
  /** Plain words on how long a saved plan is kept, for this user. */
  retention: string;
}

interface Props {
  ctx: PlanContext;
  workflowId: string;
  /** A plan that misses the user's deadline cannot be used until the conflict is resolved. */
  blocked: boolean;
  name: string;
  onName: (name: string) => void;
}

/**
 * The three separate things a planned route can become (R09):
 * - "Start navigation": the user's confirmation; navigation starts now and nothing
 *   is kept as a reusable plan. When it ends, the history setting decides.
 * - "Save trip for later": a reusable plan in "My trips", started whenever the user likes.
 * - Completed-trip history: only from navigation, never from here.
 */
export function PlanActions({ ctx, workflowId, blocked, name, onName }: Props) {
  const [busy, setBusy] = useState<'start' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [naming, setNaming] = useState(false);
  const trimmed = name.trim();
  const nameValid = trimmed.length <= TRIP_NAME_MAX && !/[<>\p{Cc}]/u.test(trimmed);

  async function start() {
    setBusy('start');
    setError(null);
    try {
      const location = await readFix();
      const r = await apiPost<{ navigation: NavigationView }>('/trips/navigate', {
        workflowId,
        location,
      });
      ctx.onNavigate(r.navigation);
    } catch (e) {
      setError(
        e instanceof ApiError || e instanceof Error ? e.message : 'Navigation could not start.',
      );
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setBusy('save');
    setError(null);
    try {
      const r = await apiPost<{ trip: Trip }>('/trips', {
        workflowId,
        ...(trimmed ? { name: trimmed } : {}),
      });
      ctx.onSaved(r.trip);
    } catch (e) {
      setError(
        e instanceof ApiError ? e.message : 'The trip could not be saved. Please try again.',
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="confirm" data-testid="plan-actions">
      {ctx.navigating ? (
        <p className="notice" role="status">
          A trip is in progress. Finish or end it before starting another.{' '}
          <button type="button" className="link" onClick={ctx.returnToNavigation}>
            Return to navigation
          </button>
        </p>
      ) : (
        <p className="muted">Nothing is saved or started until you choose.</p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="primary"
          disabled={!!busy || blocked || ctx.navigating}
          onClick={() => void start()}
        >
          {busy === 'start' ? 'Starting…' : 'Start navigation'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={!!busy || blocked || !nameValid}
          onClick={() => void save()}
        >
          {busy === 'save' ? 'Saving…' : 'Save trip for later'}
        </button>
      </div>
      <p className="muted small">
        Start navigation uses this plan now and does not save it for later. {ctx.retention}
      </p>
      {naming || trimmed ? (
        <label className="trip-name">
          Trip name (optional)
          <input
            type="text"
            value={name}
            maxLength={TRIP_NAME_MAX}
            placeholder="e.g. Saturday errands"
            aria-invalid={!nameValid}
            onChange={(e) => onName(e.target.value)}
          />
        </label>
      ) : (
        <button type="button" className="link small" onClick={() => setNaming(true)}>
          Name this trip
        </button>
      )}
      {!nameValid && (
        <p className="field-hint field-hint--warn">
          A name can have up to {TRIP_NAME_MAX} characters and cannot contain &lt; or &gt;.
        </p>
      )}
      {blocked && (
        <p className="field-hint field-hint--warn">
          This plan misses your arrival time. Choose one of the options above first.
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The genuine routes Google returned for a direct trip (E02). Choosing one asks our
 * server to recompute the totals and the deadline check; it makes no Google call.
 */
export function RouteChoice({
  plan,
  workflowId,
  onPlan,
}: {
  plan: TripPlan;
  workflowId: string;
  onPlan: (plan: TripPlan) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = plan.routeOptions;
  if (!options || options.length < 2) return null;
  const selected = plan.selectedRoute ?? 0;

  async function choose(index: number) {
    if (index === selected) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiPost<{ plan: TripPlan }>(`/workflows/${workflowId}/route`, {
        index,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      onPlan(r.plan);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That route could not be chosen.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="route-choice" data-testid="route-choice">
      <legend>Routes</legend>
      {options.map((o, i) => (
        <label key={i} className={i === selected ? 'on' : ''}>
          <input
            type="radio"
            name={`route-${workflowId}`}
            checked={i === selected}
            disabled={busy}
            onChange={() => void choose(i)}
          />
          Route {i + 1}
          {o.isDefault ? ' (recommended)' : ''}: {formatKm(o.distanceMeters)} ·{' '}
          {formatDuration(o.durationSeconds)}
        </label>
      ))}
      <p className="muted small">
        Routes from Google Maps for this direct trip. Alternatives are only offered for trips
        without stops.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
