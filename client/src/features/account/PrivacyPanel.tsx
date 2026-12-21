import { useEffect, useState } from 'react';
import { ApiError, apiDelete, apiPatch, type PrivacySettings } from '../../api/client';

interface Props {
  privacy: PrivacySettings;
  onChanged: () => void;
}

/**
 * Privacy settings (DEC-32, DEC-33). Turning history off never deletes
 * anything: the app says how many trips are kept and offers to delete them.
 */
export function PrivacyPanel({ privacy, onChanged }: Props) {
  // Shown at once; put back if the server refuses the change.
  const [current, setCurrent] = useState(privacy);
  useEffect(() => setCurrent(privacy), [privacy]);
  const [keptTrips, setKeptTrips] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function update(patch: Partial<PrivacySettings>) {
    const before = current;
    setCurrent({ ...current, ...patch });
    setBusy(true);
    setError(null);
    try {
      const r = await apiPatch<{ privacy: PrivacySettings; keptTrips: number }>(
        '/account/privacy',
        patch,
      );
      setCurrent(r.privacy);
      setKeptTrips(patch.saveTripHistory === false ? r.keptTrips : null);
      onChanged();
    } catch (e) {
      setCurrent(before);
      setError(e instanceof ApiError ? e.message : 'The setting could not be changed.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteAll() {
    if (
      !window.confirm(
        'Delete all your trip history (finished, active and unsaved trips)? Saved plans stay. This cannot be undone.',
      )
    )
      return;
    setBusy(true);
    try {
      await apiDelete('/trips?all=true');
      setKeptTrips(null);
      onChanged();
    } catch {
      setError('Your trips could not be deleted.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="privacy-panel" aria-labelledby="privacy-title">
      <h2 id="privacy-title">Privacy</h2>
      <label className="check">
        <input
          type="checkbox"
          disabled={busy}
          checked={current.saveTripHistory}
          onChange={(e) => void update({ saveTripHistory: e.target.checked })}
        />
        <span>
          <strong>Save my trip history</strong>
          <span className="muted small">
            {' '}
            When off, new trips are removed when they end or when you sign out. Plans you save for
            later are kept either way, until you delete them.
          </span>
        </span>
      </label>
      <label className="check">
        <input
          type="checkbox"
          disabled={busy}
          checked={current.savePreferences}
          onChange={(e) => void update({ savePreferences: e.target.checked })}
        />
        <span>
          <strong>Remember my route preferences</strong>
          <span className="muted small">
            {' '}
            When off, saved preferences are not used and are kept until you delete them.
          </span>
        </span>
      </label>
      {keptTrips !== null && keptTrips > 0 && (
        <div className="notice" role="status">
          <p>
            History is now off for new trips. Your {keptTrips}{' '}
            {keptTrips === 1 ? 'trip in history is' : 'trips in history are'} kept until you delete{' '}
            {keptTrips === 1 ? 'it' : 'them'}. Saved plans are not affected.
          </p>
          <button type="button" className="secondary" disabled={busy} onClick={deleteAll}>
            Delete all my trip history
          </button>
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
