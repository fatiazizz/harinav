import { useCallback, useEffect, useState } from 'react';
import {
  apiGet,
  type HealthResponse,
  type SessionResponse,
  type Trip,
  type TripPlan,
  type TripSummary,
} from './api/client';
import { useCurrentLocation } from './features/location/useCurrentLocation';
import { ManualPlanner, PlanSummary } from './features/manual-planner/ManualPlanner';
import { TripMap } from './features/map/TripMap';
import { formatClock } from './lib/format';

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [plan, setPlan] = useState<TripPlan | null>(null);
  const [trip, setTrip] = useState<Trip | null>(null);
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [plannerKey, setPlannerKey] = useState(0);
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
    setPlan(r.trip.plan);
  }

  function planAnother() {
    setTrip(null);
    setPlan(null);
    setPlannerKey((k) => k + 1);
  }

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
              <button type="button" className="secondary" onClick={planAnother}>
                Plan another trip
              </button>
            </section>
          ) : (
            <ManualPlanner
              key={plannerKey}
              location={location}
              onPlan={setPlan}
              onSaved={(t) => {
                setTrip(t);
                setPlan(t.plan);
                refreshTrips();
              }}
            />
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
