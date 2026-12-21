import { useEffect, useState } from 'react';
import { ApiError, apiGet, apiPost, type GuestTrip } from '../../api/client';
import { formatClock } from '../../lib/format';

interface Props {
  historyOn: boolean;
  onClose: (changed: boolean) => void;
}

/**
 * After sign-in: trips made as a guest in this browser are listed, and nothing
 * moves unless the user selects trips and presses "Move" (DEC-18, FR-03).
 */
export function GuestTripsDialog({ historyOn, onClose }: Props) {
  const [trips, setTrips] = useState<GuestTrip[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [conflict, setConflict] = useState(false);
  const [choice, setChoice] = useState<'account' | 'guest' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGet<{ trips: GuestTrip[] }>('/account/guest-trips')
      .then((r) => {
        if (r.trips.length === 0) onClose(false);
        else setTrips(r.trips);
      })
      .catch(() => onClose(false));
  }, [onClose]);

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function move() {
    setBusy(true);
    setError(null);
    try {
      await apiPost('/account/guest-trips/migrate', {
        tripIds: [...selected],
        ...(choice ? { activeTripChoice: choice } : {}),
      });
      onClose(true);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'active_trip_conflict') setConflict(true);
      setError(e instanceof ApiError ? e.message : 'The trips could not be moved.');
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    if (!window.confirm('Delete the trips you made as a guest in this browser?')) return;
    setBusy(true);
    try {
      await apiPost('/account/guest-trips/discard', {});
      onClose(true);
    } catch {
      setError('The guest trips could not be deleted.');
    } finally {
      setBusy(false);
    }
  }

  if (!trips) return null;
  return (
    <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="guest-trips-title">
      <h2 id="guest-trips-title">Trips from before you signed in</h2>
      <p>
        You planned {trips.length === 1 ? 'a trip' : `${trips.length} trips`} as a guest in this
        browser. Choose which ones to move to your account. Nothing is moved unless you select it.
      </p>
      <p className="muted small">
        {historyOn
          ? 'Your trip history is on, so moved trips are kept until you delete them.'
          : 'Your trip history is off, so moved trips are kept only until you sign out or they end; saved plans are kept until you delete them.'}{' '}
        Trips you do not move are deleted with the guest session.
      </p>
      <ul className="guest-trips">
        {trips.map((t) => (
          <li key={t.id}>
            <label className="check">
              <input type="checkbox" checked={selected.has(t.id)} onChange={() => toggle(t.id)} />
              <span>
                {t.originLabel} → {t.destinationLabel}
                <span className="muted small">
                  {' '}
                  · {t.stops} stop(s) · {t.status} · created {formatClock(t.createdAt)}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {conflict && (
        <fieldset className="conflict-choice">
          <legend>Both your account and the guest session have a trip in progress.</legend>
          <label className="check">
            <input
              type="radio"
              name="active-choice"
              checked={choice === 'account'}
              onChange={() => setChoice('account')}
            />
            Keep my account’s trip in progress (the guest one is cancelled)
          </label>
          <label className="check">
            <input
              type="radio"
              name="active-choice"
              checked={choice === 'guest'}
              onChange={() => setChoice('guest')}
            />
            Keep the guest trip in progress (my account’s one is cancelled)
          </label>
        </fieldset>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="button-row">
        <button
          type="button"
          className="primary"
          disabled={busy || selected.size === 0 || (conflict && !choice)}
          onClick={() => void move()}
        >
          Move selected to my account
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={() => void discard()}>
          Delete guest trips
        </button>
        <button type="button" className="link" disabled={busy} onClick={() => onClose(false)}>
          Decide later
        </button>
      </div>
    </div>
  );
}
