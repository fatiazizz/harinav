import { useCallback, useEffect, useState } from 'react';
import {
  apiGet,
  type HealthResponse,
  type SessionResponse,
  type Trip,
  type TripSummary,
} from './api/client';
import { AiPlanner } from './features/ai-planner/AiPlanner';
import { useCurrentLocation } from './features/location/useCurrentLocation';
import { ManualPlanner, PlanSummary } from './features/manual-planner/ManualPlanner';
import { TripMap } from './features/map/TripMap';
import { PlannerProvider, usePlanner, visiblePlan } from './features/planning/plannerStore';
import { formatClock } from './lib/format';

export function App() {
  return (
    <PlannerProvider>
      <AppShell />
    </PlannerProvider>
  );
}

function AppShell() {
  const { state: planner, dispatch } = usePlanner();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [trip, setTrip] = useState<Trip | null>(null);
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const mode = planner.mode;
  const location = useCurrentLocation();

  const refreshTrips = useCallback(() => {
    apiGet<{ trips: TripSummary[] }>('/trips')
      .then((r) => setTrips(r.trips))
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    Promise.all([apiGet<HealthResponse>('/health'), apiGet<SessionResponse>('/session')])
      .then(([h, s]) => {
        setHealth(h);
        setSession(s);
        refreshTrips();
      })
      .catch((e: unknown) => setStartupError(e instanceof Error ? e.message : 'Unexpected error'));
  }, [refreshTrips]);

  async function openTrip(id: string) {
    const r = await apiGet<{ trip: Trip }>(`/trips/${id}`);
    setTrip(r.trip);
  }

  // Viewing a saved trip leaves the unfinished drafts as they are.
  function closeTrip() {
    setTrip(null);
  }

  // A trip was confirmed: its drafts are finished, so the next trip starts empty.
  const saved = (t: Trip) => {
    setTrip(t);
    dispatch({ type: 'resetAll' });
    refreshTrips();
  };

  const plan = trip ? trip.plan : visiblePlan(planner);

  const focus = location.state.status === 'ready' ? location.state.position : null;

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>HariNav</h1>
          <span className="subtitle">Multi-stop driving trip planner</span>
        </div>
        <div className="topbar__status">
          {session && (
            <span className="badge">{session.sessionType === 'guest' ? 'Guest' : 'Signed in'}</span>
          )}
          {health && health.status !== 'ok' && (
            <span className="badge badge--warn">Server degraded</span>
          )}
          {health && health.providers.openai === 'missing' && (
            <span className="badge badge--warn">AI not configured</span>
          )}
          {health && health.providers.googleMaps === 'missing' && (
            <span className="badge badge--warn">Maps not configured</span>
          )}
        </div>
      </header>

      {startupError && (
        <p className="error banner" role="alert">
          Could not reach the HariNav server: {startupError}
        </p>
      )}

      <div className="layout">
        <aside className="panel">
          {trip ? (
            <section className="saved">
              <h2>Trip saved</h2>
              <p>
                <strong>{trip.originLabel}</strong> → <strong>{trip.destinationLabel}</strong>
                <br />
                <span className="muted">
                  Status: {trip.status} · {trip.stops.length - 2} stop(s)
                  {session?.sessionType === 'guest' &&
                    ' · kept in this guest session (24 h of inactivity, 7 days at most)'}
                </span>
              </p>
              {trip.plan && <PlanSummary plan={trip.plan} />}
              <button type="button" className="secondary" onClick={closeTrip}>
                Back to planning
              </button>
            </section>
          ) : (
            <>
              <div className="segmented mode-switch" role="tablist" aria-label="Planning mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'ai'}
                  className={mode === 'ai' ? 'on' : ''}
                  onClick={() => dispatch({ type: 'mode', mode: 'ai' })}
                >
                  Ask HariNav (AI)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'manual'}
                  className={mode === 'manual' ? 'on' : ''}
                  onClick={() => dispatch({ type: 'mode', mode: 'manual' })}
                >
                  Plan it myself
                </button>
              </div>
              {mode === 'ai' ? (
                <AiPlanner location={location} onSaved={saved} />
              ) : (
                <ManualPlanner location={location} onSaved={saved} />
              )}
            </>
          )}

          {trips.length > 0 && (
            <section className="trip-list">
              <h2>Your trips</h2>
              <ul>
                {trips.map((t) => (
                  <li key={t.id}>
                    <button type="button" className="link" onClick={() => void openTrip(t.id)}>
                      {t.originLabel} → {t.destinationLabel}
                    </button>
                    <span className="muted small">
                      {' '}
                      {t.status} · created {formatClock(t.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>

        <main className="map-area">
          <TripMap plan={plan} focus={focus} />
        </main>
      </div>
    </div>
  );
}
