import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPost,
  type HealthResponse,
  type LatLng,
  type ManualPrefill,
  type NavigationView,
  type SavedPlace,
  type SessionResponse,
  type Trip,
  type TripSummary,
} from './api/client';
import { AuthForm } from './features/account/AuthForm';
import { GuestTripsDialog } from './features/account/GuestTripsDialog';
import { PreferencesPanel } from './features/account/PreferencesPanel';
import { PrivacyPanel } from './features/account/PrivacyPanel';
import { SavedPlacesPanel } from './features/account/SavedPlacesPanel';
import { AiPlanner } from './features/ai-planner/AiPlanner';
import { useCurrentLocation } from './features/location/useCurrentLocation';
import { ManualPlanner } from './features/manual-planner/ManualPlanner';
import { NavigationPanel, readFix } from './features/navigation/NavigationPanel';
import { TripMap } from './features/map/TripMap';
import type { PlanContext } from './features/planning/PlanActions';
import { PlannerProvider, usePlanner, visiblePlan } from './features/planning/plannerStore';
import { TripDetail, TripsPanel } from './features/trips/TripsPanel';
import { formatClock } from './lib/format';

export function App() {
  return (
    <PlannerProvider>
      <AppShell />
    </PlannerProvider>
  );
}

/**
 * The app's views (R04). "plan" is Home. Every other view has Back and Close, and
 * switching views never loses anything: planner drafts live in the planner store,
 * and live navigation keeps running (its panel stays mounted, only hidden), with a
 * banner to return to it from anywhere.
 */
type View = 'plan' | 'trips' | 'trip' | 'navigation' | 'places' | 'account' | 'auth';

const VIEW_TITLES: Record<View, string> = {
  plan: 'Plan a trip',
  trips: 'My trips',
  trip: 'Trip',
  navigation: 'Navigation',
  places: 'Saved places',
  account: 'Account',
  auth: 'Sign in',
};

function AppShell() {
  const { state: planner, dispatch } = usePlanner();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [session, setSession] = useState<SessionResponse | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);
  const [view, setView] = useState<View>('plan');
  const backStack = useRef<View[]>([]);
  const [trip, setTrip] = useState<Trip | null>(null);
  const [trips, setTrips] = useState<TripSummary[]>([]);
  const [savedPlaces, setSavedPlaces] = useState<SavedPlace[]>([]);
  const [guestDialog, setGuestDialog] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  // Live navigation (CP7): the server holds the session; this is the latest view of it.
  const [navigation, setNavigation] = useState<NavigationView | null>(null);
  const [navResumed, setNavResumed] = useState(false);
  const [navPosition, setNavPosition] = useState<LatLng | null>(null);
  const [navStarting, setNavStarting] = useState(false);
  const [navError, setNavError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeRef = useRef<HTMLParagraphElement | null>(null);
  const restoredFor = useRef<string | null>(null);
  const mode = planner.mode;
  const location = useCurrentLocation();
  const signedIn = !!session?.user;

  // The end-of-trip message is shown at the top of the side panel, which may still be scrolled
  // down to where "End trip" was: bring it into view so it is not missed.
  useEffect(() => {
    if (notice && view !== 'navigation') noticeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [notice, view]);

  // ------------------------------------------------------------ view changes
  const go = useCallback((next: View) => {
    setView((current) => {
      if (current !== next) backStack.current = [...backStack.current, current].slice(-20);
      return next;
    });
  }, []);
  const home = useCallback(() => {
    backStack.current = [];
    setView('plan');
  }, []);
  const back = useCallback(() => {
    const previous = backStack.current.pop();
    setView(previous ?? 'plan');
  }, []);

  // ------------------------------------------------------------ data
  const refreshTrips = useCallback(() => {
    apiGet<{ trips: TripSummary[] }>('/trips')
      .then((r) => setTrips(r.trips))
      .catch(() => undefined);
  }, []);

  const refreshPlaces = useCallback(() => {
    apiGet<{ places: SavedPlace[] }>('/account/places')
      .then((r) => setSavedPlaces(r.places))
      .catch(() => setSavedPlaces([]));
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

  // Saved places belong to the signed-in account only (guests have none).
  useEffect(() => {
    if (signedIn) refreshPlaces();
    else setSavedPlaces([]);
  }, [signedIn, refreshPlaces]);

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
    home();
    const s = await refreshSession();
    setGuestDialog(s.guestTripsPending);
    refreshTrips();
  }, [dispatch, refreshSession, refreshTrips, home]);

  async function signOut() {
    await apiPost('/auth/logout', {}).catch(() => undefined);
    await identityChanged();
  }

  // ------------------------------------------------------------ trips
  async function removeTrip(id: string) {
    if (!window.confirm('Delete this trip? This cannot be undone.')) return;
    setListError(null);
    try {
      await apiDelete(`/trips/${id}`);
      if (trip?.id === id) {
        setTrip(null);
        if (view === 'trip') back();
      }
      refreshTrips();
    } catch (e) {
      setListError(e instanceof ApiError ? e.message : 'The trip could not be deleted.');
    }
  }

  async function removeAllTrips() {
    if (
      !window.confirm(
        'Delete all your trip history (finished, active and unsaved trips)? Saved plans stay. This cannot be undone.',
      )
    )
      return;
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
    setNavError(null);
    setListError(null);
    try {
      if (navigation?.tripId === id) {
        go('navigation');
        return;
      }
      const r = await apiGet<{ trip: Trip }>(`/trips/${id}`);
      setTrip(r.trip);
      go('trip');
    } catch (e) {
      setListError(e instanceof ApiError ? e.message : 'The trip could not be opened.');
    }
  }

  // After a reload, an active trip is picked up again from the server (FR-16).
  useEffect(() => {
    const active = trips.find((t) => t.status === 'active');
    if (!active || navigation || restoredFor.current === active.id) return;
    restoredFor.current = active.id;
    apiGet<{ navigation: NavigationView }>(`/trips/${active.id}/navigation`)
      .then((n) => {
        setNavigation(n.navigation);
        setNavResumed(true);
        go('navigation');
      })
      .catch(() => undefined);
  }, [trips, navigation, go]);

  // ------------------------------------------------------------ navigation
  function navigationStarted(v: NavigationView) {
    setNavigation(v);
    setNavResumed(false);
    setNotice(null);
    restoredFor.current = v.tripId;
    go('navigation');
    refreshTrips();
  }

  /** "Start navigation" on a saved plan: a fresh copy is navigated; the plan stays (R09). */
  async function startSavedPlan() {
    if (!trip) return;
    setNavStarting(true);
    setNavError(null);
    try {
      const fix = await readFix();
      const r = await apiPost<{ navigation: NavigationView }>(`/trips/${trip.id}/start`, {
        location: fix,
      });
      setNavPosition({ lat: fix.lat, lng: fix.lng });
      navigationStarted(r.navigation);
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
    setNotice(
      `Trip ${outcome.status === 'completed' ? 'completed' : 'cancelled'}. ` +
        (outcome.kept
          ? 'It is kept in your trip history, without the route or your positions.'
          : 'It was not kept, as your history setting says, and its route and positions were deleted.'),
    );
    if (view === 'navigation') home();
    refreshTrips();
  }

  // ------------------------------------------------------------ planning
  const planContext: PlanContext = {
    navigating: !!navigation,
    returnToNavigation: () => go('navigation'),
    onNavigate: (v) => {
      // The plan became the trip being navigated: the next plan starts empty.
      dispatch({ type: 'resetAll' });
      navigationStarted(v);
    },
    onSaved: (t) => {
      setTrip(t);
      setNotice(null);
      dispatch({ type: 'resetAll' });
      refreshTrips();
      go('trip');
    },
    retention: !signedIn
      ? 'A saved plan is kept in this guest session (24 h of inactivity, 7 days at most).'
      : 'A saved plan stays in My trips until you delete it, also after you sign out. It keeps the places and your settings only; routes and times are fetched fresh when you use it.',
  };

  /** E01: the same places and options in the planner, from the current location. */
  async function planAgain() {
    if (!trip) return;
    setNavError(null);
    try {
      const r = await apiGet<{ draft: ManualPrefill }>(`/trips/${trip.id}/replan`);
      // Like the AI hand-over: an edited draft is never replaced without asking.
      dispatch({ type: 'transfer', workflowId: `trip:${trip.id}`, prefill: r.draft });
      home();
    } catch (e) {
      setNavError(e instanceof ApiError ? e.message : 'This trip cannot be planned again.');
    }
  }

  // ------------------------------------------------------------ map
  const plan = view === 'trip' && trip ? trip.plan : view === 'plan' ? visiblePlan(planner) : null;
  const showNavOnMap = !!navigation && (view === 'navigation' || !plan);
  const focus = location.state.status === 'ready' ? location.state.position : null;

  const navItems: { view: View; label: string; show: boolean }[] = [
    { view: 'plan', label: 'Plan', show: true },
    { view: 'trips', label: 'My trips', show: true },
    { view: 'places', label: 'Saved places', show: signedIn },
    { view: 'account', label: 'Account', show: signedIn },
  ];

  return (
    <div className="app">
      <header className="topbar">
        <div>
          <h1>
            <button type="button" className="brand" onClick={home} aria-label="HariNav home">
              HariNav
            </button>
          </h1>
          <span className="subtitle">Multi-stop driving trip planner</span>
        </div>
        <nav className="topnav" aria-label="Main">
          {navItems
            .filter((n) => n.show)
            .map((n) => (
              <button
                key={n.view}
                type="button"
                className={view === n.view ? 'on' : ''}
                aria-current={view === n.view ? 'page' : undefined}
                onClick={() => (n.view === 'plan' ? home() : go(n.view))}
              >
                {n.label}
              </button>
            ))}
          {navigation && (
            <button
              type="button"
              className={view === 'navigation' ? 'on nav-live' : 'nav-live'}
              aria-current={view === 'navigation' ? 'page' : undefined}
              onClick={() => go('navigation')}
            >
              Navigation
            </button>
          )}
        </nav>
        <div className="topbar__status">
          {session && !session.user && (
            <>
              <span className="badge">Guest</span>
              <button type="button" className="link" onClick={() => go('auth')}>
                Sign in or create account
              </button>
            </>
          )}
          {session?.user && (
            <>
              <span className="badge" title="Signed in">
                {session.user.email}
              </span>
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
          {navigation && view !== 'navigation' && (
            <div className="active-trip" role="status" data-testid="active-trip-banner">
              <span>
                <strong>Trip in progress.</strong>{' '}
                {navigation.next &&
                  `Next: ${navigation.next.displayName ?? navigation.next.label}.`}
                {navigation.eta && ` ETA ${formatClock(navigation.eta)}.`}
              </span>
              <button type="button" className="primary" onClick={() => go('navigation')}>
                Return to navigation
              </button>
            </div>
          )}

          {view !== 'plan' && (
            <div className="view-bar">
              <button type="button" className="link" onClick={back}>
                ← Back
              </button>
              <span className="view-bar__title">{VIEW_TITLES[view]}</span>
              <button type="button" className="link" onClick={home} aria-label="Close">
                Close ✕
              </button>
            </div>
          )}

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

          {notice && view !== 'navigation' && (
            <p className="notice" role="status" data-testid="trip-ended" ref={noticeRef}>
              {notice}{' '}
              <button type="button" className="link small" onClick={() => setNotice(null)}>
                Dismiss
              </button>
            </p>
          )}

          {/* Mounted while a trip is navigated, whatever the view: tracking never stops. */}
          {navigation && (
            <div hidden={view !== 'navigation'}>
              <NavigationPanel
                view={navigation}
                resumed={navResumed}
                onView={setNavigation}
                onPosition={setNavPosition}
                onEnded={navigationEnded}
              />
              <p className="muted small">
                Navigation keeps running while you use the rest of HariNav in this tab.
              </p>
            </div>
          )}
          {view === 'navigation' && !navigation && (
            <p className="muted">No trip is being navigated.</p>
          )}

          {view === 'auth' && <AuthForm onDone={() => void identityChanged()} onCancel={back} />}

          {view === 'account' && session?.privacy && (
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

          {view === 'places' &&
            (signedIn ? (
              <SavedPlacesPanel places={savedPlaces} onChanged={refreshPlaces} />
            ) : (
              <p className="muted">Sign in to save Home, Work and favourite places.</p>
            ))}

          {view === 'trips' && (
            <TripsPanel
              trips={trips}
              onOpen={(id) => void openTrip(id)}
              onDelete={(id) => void removeTrip(id)}
              onDeleteAll={() => void removeAllTrips()}
              error={listError}
            />
          )}

          {view === 'trip' && trip && (
            <TripDetail
              key={trip.id}
              trip={trip}
              session={session}
              navigating={!!navigation}
              starting={navStarting}
              startError={navError}
              onStart={() => void startSavedPlan()}
              onReturnToNavigation={() => go('navigation')}
              onPlanAgain={() => void planAgain()}
              onRenamed={(t) => {
                setTrip(t);
                refreshTrips();
              }}
              onDelete={() => void removeTrip(trip.id)}
            />
          )}

          {view === 'plan' && (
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
                <AiPlanner location={location} ctx={planContext} />
              ) : (
                <ManualPlanner location={location} ctx={planContext} savedPlaces={savedPlaces} />
              )}
            </>
          )}
        </aside>

        <main className="map-area">
          <TripMap
            plan={showNavOnMap ? null : plan}
            focus={focus}
            navigation={showNavOnMap ? navigation : null}
            position={navPosition}
          />
        </main>
      </div>
    </div>
  );
}
