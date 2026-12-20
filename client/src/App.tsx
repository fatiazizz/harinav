import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPost,
  type HealthResponse,
  type LatLng,
  type NavigationView,
  type SessionResponse,
  type Trip,
  type TripSummary,
} from './api/client';
import { AuthForm } from './features/account/AuthForm';
import { GuestTripsDialog } from './features/account/GuestTripsDialog';
import { PreferencesPanel } from './features/account/PreferencesPanel';
import { PrivacyPanel } from './features/account/PrivacyPanel';
import { AiPlanner } from './features/ai-planner/AiPlanner';
import { useCurrentLocation } from './features/location/useCurrentLocation';
import { ManualPlanner, PlanSummary } from './features/manual-planner/ManualPlanner';
import { NavigationPanel, readFix } from './features/navigation/NavigationPanel';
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
  const [panel, setPanel] = useState<'auth' | 'account' | null>(null);
  const [guestDialog, setGuestDialog] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  // Live navigation (CP7): the server holds the session; this is the latest view of it.
  const [navigation, setNavigation] = useState<NavigationView | null>(null);
  const [navResumed, setNavResumed] = useState(false);
  const [navPosition, setNavPosition] = useState<LatLng | null>(null);
  const [navStarting, setNavStarting] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const [tripEnded, setTripEnded] = useState<string | null>(null);
  const restoredFor = useRef<string | null>(null);
  const mode = planner.mode;
  const location = useCurrentLocation();

  const refreshTrips = useCallback(() => {
    apiGet<{ trips: TripSummary[] }>('/trips')
      .then((r) => setTrips(r.trips))
      .catch(() => undefined);
  }, []);

  const refreshSession = useCallback(async () => {
    const s = await apiGet<SessionResponse>('/session');
    setSession(s);
    return s;
  }, []);

  useEffect(() => {
    Promise.all([apiGet<HealthResponse>('/health'), refreshSession()])
      .then(([h, s]) => {
        setHealth(h);
        setGuestDialog(s.guestTripsPending);
        refreshTrips();
      })
      .catch((e: unknown) => setStartupError(e instanceof Error ? e.message : 'Unexpected error'));
  }, [refreshTrips, refreshSession]);

  /**
   * Signing in or out changes whose data this page shows: unfinished drafts,
   * the open trip and the trip list all belong to the previous identity, so
   * they are cleared (nothing is kept in the browser's storage).
   */
  const identityChanged = useCallback(async () => {
    dispatch({ type: 'resetAll' });
    setTrip(null);
    setNavigation(null);
    restoredFor.current = null;
    setPanel(null);
    const s = await refreshSession();
    setGuestDialog(s.guestTripsPending);
    refreshTrips();
  }, [dispatch, refreshSession, refreshTrips]);

  async function signOut() {
    await apiPost('/auth/logout', {}).catch(() => undefined);
    await identityChanged();
  }

  async function removeTrip(id: string) {
    if (!window.confirm('Delete this trip? This cannot be undone.')) return;
    setListError(null);
    try {
      await apiDelete(`/trips/${id}`);
      if (trip?.id === id) setTrip(null);
      refreshTrips();
    } catch (e) {
      setListError(e instanceof ApiError ? e.message : 'The trip could not be deleted.');
    }
  }

  async function removeAllTrips() {
    if (!window.confirm('Delete all your trips? This cannot be undone.')) return;
    setListError(null);
    try {
      await apiDelete('/trips?all=true');
      setTrip(null);
      refreshTrips();
    } catch (e) {
      setListError(e instanceof ApiError ? e.message : 'Your trips could not be deleted.');
    }
  }

  async function openTrip(id: string) {
    const r = await apiGet<{ trip: Trip }>(`/trips/${id}`);
    setTrip(r.trip);
    setTripEnded(null);
    setNavError(null);
    if (r.trip.status === 'active') {
      const n = await apiGet<{ navigation: NavigationView }>(`/trips/${id}/navigation`);
      setNavigation(n.navigation);
    } else {
      setNavigation(null);
    }
  }

  // After a reload, an active trip is picked up again from the server (FR-16).
  useEffect(() => {
    const active = trips.find((t) => t.status === 'active');
    if (!active || navigation || restoredFor.current === active.id) return;
    restoredFor.current = active.id;
    void openTrip(active.id)
      .then(() => setNavResumed(true))
      .catch(() => undefined);
  }, [trips, navigation]);

  async function startNavigation() {
    if (!trip) return;
    setNavStarting(true);
    setNavError(null);
    try {
      const fix = await readFix();
      const r = await apiPost<{ navigation: NavigationView }>(`/trips/${trip.id}/start`, {
        location: fix,
      });
      setNavigation(r.navigation);
      setNavResumed(false);
      setNavPosition({ lat: fix.lat, lng: fix.lng });
      setTrip({ ...trip, status: 'active' });
      restoredFor.current = trip.id;
      refreshTrips();
    } catch (e) {
      setNavError(
        e instanceof ApiError || e instanceof Error ? e.message : 'Navigation could not start.',
      );
    } finally {
      setNavStarting(false);
    }
  }

  function navigationEnded(outcome: { status: 'completed' | 'cancelled'; kept: boolean }) {
    setNavigation(null);
    setNavPosition(null);
    setTrip(null);
    setTripEnded(
      `Trip ${outcome.status === 'completed' ? 'completed' : 'cancelled'}. ` +
        (outcome.kept
          ? 'It is kept in your trip history, without the route or your positions.'
          : 'It was not kept, as your history setting says, and its route and positions were deleted.'),
    );
    refreshTrips();
  }

  // Viewing a saved trip leaves the unfinished drafts as they are.
  function closeTrip() {
    setTrip(null);
  }

  // A trip was confirmed: its drafts are finished, so the next trip starts empty.
  const saved = (t: Trip) => {
    setTrip(t);
    setTripEnded(null);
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
          {session && !session.user && (
            <>
              <span className="badge">Guest</span>
              <button type="button" className="link" onClick={() => setPanel('auth')}>
                Sign in or create account
              </button>
            </>
          )}
          {session?.user && (
            <>
              <span className="badge" title="Signed in">
                {session.user.email}
              </span>
              <button
                type="button"
                className="link"
                onClick={() => setPanel(panel === 'account' ? null : 'account')}
              >
                Account
              </button>
              <button type="button" className="link" onClick={() => void signOut()}>
                Sign out
              </button>
            </>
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
          {guestDialog && session?.user && (
            <GuestTripsDialog
              historyOn={session.privacy?.saveTripHistory ?? false}
              onClose={(changed) => {
                setGuestDialog(false);
                if (changed) refreshTrips();
                void refreshSession();
              }}
            />
          )}
          {panel === 'auth' && (
            <AuthForm onDone={() => void identityChanged()} onCancel={() => setPanel(null)} />
          )}
          {panel === 'account' && session?.privacy && (
            <>
              <PrivacyPanel
                privacy={session.privacy}
                onChanged={() => {
                  void refreshSession();
                  refreshTrips();
                }}
              />
              <PreferencesPanel enabled={session.privacy.savePreferences} />
            </>
          )}
          {tripEnded && !trip && (
            <p className="notice" role="status" data-testid="trip-ended">
              {tripEnded}
            </p>
          )}
          {trip && navigation ? (
            <NavigationPanel
              view={navigation}
              resumed={navResumed}
              onView={setNavigation}
              onPosition={setNavPosition}
              onEnded={navigationEnded}
            />
          ) : trip ? (
            <section className="saved">
              <h2>Trip saved</h2>
              <p>
                <strong>{trip.originLabel}</strong> → <strong>{trip.destinationLabel}</strong>
                <br />
                <span className="muted">
                  Status: {trip.status} · {trip.stops.length - 2} stop(s)
                  {session?.sessionType === 'guest' &&
                    ' · kept in this guest session (24 h of inactivity, 7 days at most)'}
                  {session?.user &&
                    (trip.retainInHistory
                      ? ' · kept in your trip history'
                      : ' · history is off: kept until the trip ends or you sign out')}
                </span>
              </p>
              {trip.plan && <PlanSummary plan={trip.plan} />}
              {trip.status === 'planned' && (
                <div className="nav-start">
                  <button
                    type="button"
                    className="primary"
                    disabled={navStarting}
                    onClick={() => void startNavigation()}
                  >
                    {navStarting ? 'Starting…' : 'Start navigation'}
                  </button>
                  <p className="muted small">
                    The route and arrival time are recalculated from where you are when you start.
                  </p>
                </div>
              )}
              {navError && (
                <p className="error" role="alert">
                  {navError}
                </p>
              )}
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
                    </span>{' '}
                    <button
                      type="button"
                      className="link small"
                      aria-label={`Delete trip ${t.originLabel} to ${t.destinationLabel}`}
                      onClick={() => void removeTrip(t.id)}
                    >
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
              {listError && (
                <p className="error" role="alert">
                  {listError}
                </p>
              )}
              <button type="button" className="link small" onClick={() => void removeAllTrips()}>
                Delete all my trips
              </button>
            </section>
          )}
        </aside>

        <main className="map-area">
          <TripMap plan={plan} focus={focus} navigation={navigation} position={navPosition} />
        </main>
      </div>
    </div>
  );
}
