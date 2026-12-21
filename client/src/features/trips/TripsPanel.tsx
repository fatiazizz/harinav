import { useState } from 'react';
import {
  ApiError,
  apiPatch,
  type SessionResponse,
  type Trip,
  type TripSummary,
} from '../../api/client';
import { formatClock } from '../../lib/format';
import { PlanSummary } from '../manual-planner/ManualPlanner';
import { TRIP_NAME_MAX } from '../planning/PlanActions';

function when(iso: string) {
  const d = new Date(iso);
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${formatClock(iso)}`;
}

/**
 * "My trips" (R09): three separate groups.
 * - Saved plans: trips the user chose to keep for later; start one at any time.
 * - In progress: the trip being navigated (at most one).
 * - History: finished trips, kept only when trip history is on (DEC-33).
 */
export function TripsPanel({
  trips,
  onOpen,
  onDelete,
  onDeleteAll,
  error,
}: {
  trips: TripSummary[];
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  onDeleteAll: () => void;
  error: string | null;
}) {
  const groups = [
    {
      key: 'saved',
      title: 'Saved plans',
      empty: 'No saved plans. Plan a trip and choose “Save trip for later”.',
      list: trips.filter((t) => t.status === 'planned' && t.savedPlan),
    },
    {
      key: 'active',
      title: 'In progress',
      empty: null,
      list: trips.filter((t) => t.status === 'active'),
    },
    {
      key: 'history',
      title: 'History',
      empty: 'No finished trips kept.',
      list: trips.filter((t) => t.status === 'completed' || t.status === 'cancelled'),
    },
  ];
  return (
    <section className="trip-list" aria-labelledby="trips-title" data-testid="trip-list">
      <h2 id="trips-title">My trips</h2>
      {groups.map((g) =>
        g.list.length === 0 && !g.empty ? null : (
          <div key={g.key} className="trip-group" data-testid={`trips-${g.key}`}>
            <h3>{g.title}</h3>
            {g.list.length === 0 ? (
              <p className="muted small">{g.empty}</p>
            ) : (
              <ul>
                {g.list.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="link" onClick={() => onOpen(t.id)}>
                      {t.title}
                    </button>
                    <span className="muted small">
                      {' '}
                      {t.status === 'planned'
                        ? `saved ${when(t.createdAt)}`
                        : t.status === 'active'
                          ? 'navigating now'
                          : `${t.status} ${when(t.completedAt ?? t.createdAt)}`}
                    </span>{' '}
                    {t.status !== 'active' && (
                      <button
                        type="button"
                        className="link small"
                        aria-label={`Delete trip ${t.title}`}
                        onClick={() => onDelete(t.id)}
                      >
                        Delete
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ),
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {trips.length > 0 && (
        <button type="button" className="link small" onClick={onDeleteAll}>
          Delete all my trips
        </button>
      )}
    </section>
  );
}

/** One trip: a saved plan (start it, plan it again) or a history record (plan it again). */
export function TripDetail({
  trip,
  session,
  navigating,
  starting,
  startError,
  onStart,
  onReturnToNavigation,
  onPlanAgain,
  onRenamed,
  onDelete,
}: {
  trip: Trip;
  session: SessionResponse | null;
  navigating: boolean;
  starting: boolean;
  startError: string | null;
  onStart: () => void;
  onReturnToNavigation: () => void;
  onPlanAgain: () => void;
  onRenamed: (trip: Trip) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(trip.customName ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const nameValid = trimmed.length <= TRIP_NAME_MAX && !/[<>\p{Cc}]/u.test(trimmed);

  async function saveName(customName: string | null) {
    setBusy(true);
    setError(null);
    try {
      const r = await apiPatch<{ trip: Trip }>(`/trips/${trip.id}`, { customName });
      onRenamed(r.trip);
      setEditing(false);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The name could not be changed.');
    } finally {
      setBusy(false);
    }
  }

  const kind =
    trip.status === 'planned'
      ? 'Saved plan'
      : trip.status === 'active'
        ? 'In progress'
        : trip.status === 'completed'
          ? 'Completed trip'
          : 'Cancelled trip';
  const retention =
    trip.status === 'planned'
      ? !session?.user
        ? 'Kept in this guest session (24 h of inactivity, 7 days at most).'
        : trip.retainInHistory
          ? 'Kept until you delete it. Its route preview is removed after 30 days; the places stay.'
          : 'Trip history is off, so this plan is kept only until you sign out.'
      : trip.status === 'active'
        ? null
        : 'Kept in your trip history without the route or your positions.';

  return (
    <section className="saved" aria-labelledby="trip-title" data-testid="trip-detail">
      <p className="muted small">{kind}</p>
      {editing ? (
        <div className="rename">
          <label>
            Trip name
            <input
              type="text"
              value={name}
              maxLength={TRIP_NAME_MAX}
              aria-invalid={!nameValid}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div className="button-row">
            <button
              type="button"
              className="primary"
              disabled={busy || !trimmed || !nameValid}
              onClick={() => void saveName(trimmed)}
            >
              Save name
            </button>
            {trip.customName && (
              <button
                type="button"
                className="link"
                disabled={busy}
                onClick={() => void saveName(null)}
              >
                Use the default name
              </button>
            )}
            <button type="button" className="link" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <h2 id="trip-title">
          {trip.title}{' '}
          <button
            type="button"
            className="link small"
            onClick={() => {
              setName(trip.customName ?? '');
              setEditing(true);
            }}
          >
            Rename
          </button>
        </h2>
      )}
      <p>
        <strong>{trip.originLabel}</strong> → <strong>{trip.destinationLabel}</strong>
        <br />
        <span className="muted">
          {trip.stops.length - 2} stop(s)
          {retention && ` · ${retention}`}
        </span>
      </p>
      {trip.plan ? (
        <PlanSummary plan={trip.plan} />
      ) : (
        trip.status === 'planned' && (
          <p className="muted small">
            The route is worked out again from where you are when you start.
          </p>
        )
      )}

      <div className="button-row">
        {trip.status === 'planned' && (
          <button
            type="button"
            className="primary"
            disabled={starting || navigating}
            onClick={onStart}
          >
            {starting ? 'Starting…' : 'Start navigation'}
          </button>
        )}
        {trip.status === 'active' && (
          <button type="button" className="primary" onClick={onReturnToNavigation}>
            Return to navigation
          </button>
        )}
        {trip.status !== 'active' && (
          <button type="button" className="secondary" onClick={onPlanAgain}>
            Plan this trip again
          </button>
        )}
        {trip.status !== 'active' && (
          <button type="button" className="link" onClick={onDelete}>
            Delete
          </button>
        )}
      </div>
      {trip.status === 'planned' && !navigating && (
        <p className="muted small">
          Starting uses a fresh copy from where you are; this saved plan stays for next time.
        </p>
      )}
      {trip.status === 'planned' && navigating && (
        <p className="notice" role="status">
          A trip is in progress. Finish or end it before starting another.{' '}
          <button type="button" className="link" onClick={onReturnToNavigation}>
            Return to navigation
          </button>
        </p>
      )}
      {trip.status !== 'active' && (
        <p className="muted small">
          “Plan this trip again” fills in the planner with the same places and options, starting
          from your current location. Nothing is planned until you choose.
        </p>
      )}
      {(error || startError) && (
        <p className="error" role="alert">
          {error ?? startError}
        </p>
      )}
    </section>
  );
}
