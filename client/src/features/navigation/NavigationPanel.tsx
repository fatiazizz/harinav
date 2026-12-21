import { useEffect, useRef, useState } from 'react';
import {
  aliasNote,
  ApiError,
  apiPost,
  placeName,
  type LatLng,
  type NavigationView,
} from '../../api/client';
import { formatClock, formatDuration, formatKm } from '../../lib/format';

export interface Fix {
  lat: number;
  lng: number;
  accuracyM: number;
}

/** One fresh, precise position (used to start navigation). */
export function readFix(): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('This browser cannot share your location, so it cannot navigate.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracyM: p.coords.accuracy }),
      (e) =>
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? 'Navigation needs your location. Allow location for this site in your browser.'
              : 'Your location could not be found right now. Please try again.',
          ),
        ),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  });
}

type Gps = 'waiting' | 'ok' | 'denied' | 'unavailable' | 'unsupported';

/** A position older than this is not sent: the app says it is waiting for location. */
const STALE_FIX_MS = 60_000;

interface Props {
  view: NavigationView;
  resumed: boolean;
  onView: (v: NavigationView) => void;
  onPosition: (p: LatLng | null) => void;
  onEnded: (outcome: { status: 'completed' | 'cancelled'; kept: boolean }) => void;
}

/**
 * Live navigation (CP7, FR-12): the browser's position is sent about every 15 s
 * while this page is open; the server refreshes the ETA, follows the stops and
 * reroutes when needed. Foreground only (DEC-31); no voice guidance.
 */
export function NavigationPanel({ view, resumed, onView, onPosition, onEnded }: Props) {
  const [gps, setGps] = useState<Gps>('waiting');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<(Fix & { at: number }) | null>(null);
  const sending = useRef(false);
  const tripId = view.tripId;
  const interval = view.updateIntervalMs;
  // Callbacks from the parent change on every render; the timers use the latest ones.
  const callbacks = useRef({ onView, onPosition, onEnded });
  callbacks.current = { onView, onPosition, onEnded };

  useEffect(() => {
    if (!('geolocation' in navigator)) {
      setGps('unsupported');
      return;
    }
    const id = navigator.geolocation.watchPosition(
      (p) => {
        latest.current = {
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          accuracyM: p.coords.accuracy,
          at: Date.now(),
        };
        setGps('ok');
        callbacks.current.onPosition({ lat: p.coords.latitude, lng: p.coords.longitude });
      },
      (e) => setGps(e.code === e.PERMISSION_DENIED ? 'denied' : 'unavailable'),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
    return () => {
      navigator.geolocation.clearWatch(id);
      callbacks.current.onPosition(null);
    };
  }, [tripId]);

  useEffect(() => {
    const send = async () => {
      const fix = latest.current;
      if (!fix || Date.now() - fix.at > STALE_FIX_MS || sending.current) return;
      sending.current = true;
      try {
        const r = await apiPost<{ navigation: NavigationView }>(`/trips/${tripId}/location`, {
          lat: fix.lat,
          lng: fix.lng,
          accuracyM: fix.accuracyM,
        });
        setError(null);
        callbacks.current.onView(r.navigation);
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.code === 'not_navigating')) {
          setError('This trip is no longer being navigated.');
        } else {
          setError('The last location update did not reach HariNav. Trying again.');
        }
      } finally {
        sending.current = false;
      }
    };
    const first = window.setTimeout(() => void send(), 2_000);
    const timer = window.setInterval(() => void send(), interval);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [tripId, interval]);

  async function act(path: string, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiPost<{ navigation: NavigationView }>(path, {});
      onView(r.navigation);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That did not work. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function end(action: 'complete' | 'cancel') {
    const question =
      action === 'cancel'
        ? 'Cancel this trip? Navigation stops.'
        : view.arrivedAtDestination
          ? null
          : 'End this trip now? You have not reached the destination yet.';
    if (question && !window.confirm(question)) return;
    setBusy(true);
    try {
      const r = await apiPost<{ kept: boolean }>(`/trips/${tripId}/${action}`, {});
      onEnded({ status: action === 'complete' ? 'completed' : 'cancelled', kept: r.kept });
    } catch (e) {
      setError(
        e instanceof ApiError ? e.message : 'The trip could not be ended. Please try again.',
      );
      setBusy(false);
    }
  }

  const next = view.next;
  // CP8-UAT-09: the place's name everywhere; a typed search fragment is never shown.
  const nextName = next ? placeName(next) : null;
  const nextNote = next && next.kind === 'stop' ? aliasNote(next) : null;
  const destination = view.stops[view.stops.length - 1]!;
  const stopsAhead = view.stops.filter((s) => s.status === 'pending' || s.status === 'arrived');

  return (
    <section className="navigation" aria-labelledby="nav-title" data-testid="navigation">
      <h2 id="nav-title">Navigating</h2>
      {resumed && (
        <p className="muted small" data-testid="nav-resumed">
          Navigation resumed after the page reloaded.
        </p>
      )}

      <GpsStatus gps={gps} view={view} />

      <div className="nav-next" data-testid="nav-next">
        {view.arrivedAtDestination ? (
          <strong>You have arrived at {placeName(destination)}.</strong>
        ) : next ? (
          <>
            <span className="muted small">{next.status === 'arrived' ? 'At' : 'Next'}</span>{' '}
            <strong>{nextName}</strong>
            {nextNote && <span className="muted small"> ({nextNote})</span>}
          </>
        ) : null}
      </div>

      <dl className="nav-figures">
        <div>
          <dt>ETA</dt>
          <dd data-testid="nav-eta">{view.eta ? formatClock(view.eta) : '—'}</dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd>
            {view.remainingDistanceM !== null ? formatKm(view.remainingDistanceM) : '—'}
            {view.remainingDrivingS !== null &&
              ` · ${formatDuration(view.remainingDrivingS)} driving`}
            {!!view.remainingStopS && ` + ${formatDuration(view.remainingStopS)} at stops`}
          </dd>
        </div>
      </dl>
      <p className="muted small">
        Estimated: the route&apos;s driving time for the part still ahead, plus your stop times.
        {view.lastUpdateAt && ` Updated ${formatClock(view.lastUpdateAt)}.`}
      </p>

      {view.deadline && <DeadlineLine deadline={view.deadline} />}

      <Notice view={view} />

      {next?.kind === 'stop' && !view.arrivedAtDestination && (
        <div className="nav-actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => void act(`/trips/${tripId}/stops/${next.seq}/done`)}
          >
            Done at {nextName}
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() =>
              void act(
                `/trips/${tripId}/stops/${next.seq}/skip`,
                `Skip ${nextName}? The route will be recalculated without it.`,
              )
            }
          >
            Skip this stop
          </button>
        </div>
      )}

      <h3 className="small">Stops ahead</h3>
      <ol className="nav-stops" data-testid="nav-stops">
        {stopsAhead.map((s) => (
          <li key={s.seq}>
            {placeName(s)}
            <span className="muted small">
              {s.kind === 'destination' ? ' · destination' : ` · ${s.minutes} min stop`}
              {s.status === 'arrived' && ' · you are here'}
            </span>
          </li>
        ))}
      </ol>

      <div className="nav-actions">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => void end('complete')}
        >
          End trip
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => void end('cancel')}
        >
          Cancel trip
        </button>
      </div>
      <p className="muted small">
        Keep this page open while driving: browsers do not share your location reliably in the
        background. Your last three positions are kept only while the trip is active.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function GpsStatus({ gps, view }: { gps: Gps; view: NavigationView }) {
  if (gps === 'ok') {
    return view.accuracyM !== null ? (
      <p className="muted small" data-testid="nav-gps">
        Location ±{view.accuracyM} m
        {view.accuracyM > view.maxAccuracyM &&
          ` (updates less precise than ±${view.maxAccuracyM} m are not used)`}
      </p>
    ) : null;
  }
  const text: Record<Exclude<Gps, 'ok'>, string> = {
    waiting: 'Waiting for your location…',
    denied:
      'Location permission was denied, so navigation cannot follow you. Allow location for this site.',
    unavailable: 'Your location is not available right now. Updates will resume when it is.',
    unsupported: 'This browser cannot share your location.',
  };
  return (
    <p className={gps === 'waiting' ? 'muted small' : 'error'} role="status" data-testid="nav-gps">
      {text[gps]}
    </p>
  );
}

function DeadlineLine({ deadline }: { deadline: NonNullable<NavigationView['deadline']> }) {
  const basis =
    deadline.kind === 'clock'
      ? 'the time you gave'
      : deadline.kind === 'relative'
        ? 'your time window, counted from when you started'
        : 'your trip-length limit, counted from when you started';
  const state =
    deadline.status === 'late'
      ? `about ${deadline.minutes} min late`
      : deadline.status === 'at_risk'
        ? `at risk: ${deadline.minutes > 0 ? `${deadline.minutes} min` : 'less than a minute'} to spare`
        : `on time, ${deadline.minutes > 0 ? `${deadline.minutes} min` : 'less than a minute'} to spare`;
  return (
    <p className={`deadline deadline--${deadline.status}`} data-testid="nav-deadline">
      Arrive by <strong>{formatClock(deadline.at)}</strong> ({basis}): {state}.
    </p>
  );
}

function Notice({ view }: { view: NavigationView }) {
  const n = view.notice;
  const next = view.next;
  const text: Partial<Record<NonNullable<typeof n>, string>> = {
    started: 'Navigation started. The route was recalculated from where you are.',
    off_route: `You seem to be off the route (${view.offRoute.count} of ${view.offRoute.needed} checks before a new route).`,
    rerouted: 'New route from where you are, keeping your remaining stops in the same order.',
    reroute_waiting:
      'Still off the route. A new route is calculated at most once a minute; it will follow shortly.',
    reroute_failed:
      'A new route could not be calculated right now, so the previous one is still shown. HariNav will try again.',
    inaccurate: `Your location was not precise enough (±${view.accuracyM ?? '?'} m), so this update was not used.`,
    arrived_stop: next ? `You have arrived at ${placeName(next)}.` : undefined,
    left_stop: 'On to the next stop.',
    stop_done: 'Stop marked as done.',
    stop_skipped: 'Stop skipped. The route was recalculated without it.',
  };
  const message = n ? text[n] : undefined;
  if (!message) return null;
  const warn = n === 'reroute_failed' || n === 'inaccurate' || n === 'off_route';
  return (
    <p className={warn ? 'notice notice--warn' : 'notice'} role="status" data-testid="nav-notice">
      {message}
    </p>
  );
}
