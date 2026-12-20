import { useEffect, useState } from 'react';
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPatch,
  apiPut,
  type PreferenceKey,
  type PreferencesResponse,
  type StoredPreference,
} from '../../api/client';

type Value = boolean | number | string;

interface Field {
  key: PreferenceKey;
  name: string;
  help: string;
  initial: Value;
  show: (v: Value) => string;
}

// Only the four approved fields (DL-05). Nothing else can be saved.
const FIELDS: Field[] = [
  {
    key: 'avoid_tolls',
    name: 'Tolls',
    help: 'Used for AI plans unless your request says otherwise.',
    initial: true,
    show: (v) => (v ? 'Avoid tolls' : 'Tolls are fine'),
  },
  {
    key: 'avoid_highways',
    name: 'Highways',
    help: 'Used for AI plans unless your request says otherwise.',
    initial: true,
    show: (v) => (v ? 'Avoid highways' : 'Highways are fine'),
  },
  {
    key: 'preferred_stop_duration_minutes',
    name: 'Usual stop time',
    help: 'For stops where you do not give a time (5 to 120 minutes).',
    initial: 15,
    show: (v) => `${String(v)} min`,
  },
  {
    key: 'preferred_fuel_type',
    name: 'Fuel type',
    help: 'Used only when a plan has a fuel or charging stop.',
    initial: 'regular',
    show: (v) => String(v).charAt(0).toUpperCase() + String(v).slice(1),
  },
];

/**
 * Saved route preferences (Capability D, FR-25 to FR-29). Signed-in users only.
 * Saving needs the "Remember my route preferences" switch (DEC-34); turning a
 * preference off or deleting it is always possible.
 */
export function PreferencesPanel({ enabled }: { enabled: boolean }) {
  const [saved, setSaved] = useState<StoredPreference[] | null>(null);
  const [drafts, setDrafts] = useState<Partial<Record<PreferenceKey, Value>>>({});
  const [busy, setBusy] = useState<PreferenceKey | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    apiGet<PreferencesResponse>('/account/preferences')
      .then((r) => live && setSaved(r.preferences))
      .catch(() => live && setError('Your preferences could not be loaded.'));
    return () => {
      live = false;
    };
  }, [enabled]);

  async function act(key: PreferenceKey, run: () => Promise<void>) {
    setBusy(key);
    setError(null);
    try {
      await run();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'The preference could not be changed.');
    } finally {
      setBusy(null);
    }
  }

  const replace = (p: StoredPreference) =>
    setSaved((list) => [...(list ?? []).filter((x) => x.key !== p.key), p]);

  if (!saved) {
    return (
      <section className="preferences-panel" aria-labelledby="prefs-title">
        <h2 id="prefs-title">Saved preferences</h2>
        <p className="muted">{error ?? 'Loading…'}</p>
      </section>
    );
  }

  return (
    <section className="preferences-panel" aria-labelledby="prefs-title">
      <h2 id="prefs-title">Saved preferences</h2>
      {!enabled && (
        <p className="notice" data-testid="prefs-off">
          Remembering preferences is off, so saved preferences are not used and nothing new can be
          saved. Turn on “Remember my route preferences” above to save. You can still turn off or
          delete what is saved.
        </p>
      )}
      <ul className="pref-list">
        {FIELDS.map((f) => {
          const stored = saved.find((p) => p.key === f.key);
          const value = drafts[f.key] ?? stored?.value ?? f.initial;
          const setDraft = (v: Value) => setDrafts((d) => ({ ...d, [f.key]: v }));
          const disabled = busy !== null;
          return (
            <li key={f.key} className="pref-row" data-testid={`pref-${f.key}`}>
              <div className="pref-head">
                <strong>{f.name}</strong>
                <span className="muted small" data-testid={`pref-status-${f.key}`}>
                  {stored
                    ? `Saved: ${f.show(stored.value)}${stored.isActive ? '' : ' (turned off)'}`
                    : 'Not saved'}
                </span>
              </div>
              <p className="muted small">{f.help}</p>
              <div className="pref-controls">
                {typeof f.initial === 'boolean' && (
                  <select
                    aria-label={f.name}
                    value={value ? 'yes' : 'no'}
                    disabled={!enabled || disabled}
                    onChange={(e) => setDraft(e.target.value === 'yes')}
                  >
                    <option value="yes">{f.show(true)}</option>
                    <option value="no">{f.show(false)}</option>
                  </select>
                )}
                {f.key === 'preferred_stop_duration_minutes' && (
                  <input
                    type="number"
                    aria-label={`${f.name} in minutes`}
                    min={5}
                    max={120}
                    step={1}
                    value={String(value)}
                    disabled={!enabled || disabled}
                    onChange={(e) => setDraft(Number(e.target.value))}
                  />
                )}
                {f.key === 'preferred_fuel_type' && (
                  <select
                    aria-label={f.name}
                    value={String(value)}
                    disabled={!enabled || disabled}
                    onChange={(e) => setDraft(e.target.value)}
                  >
                    {['regular', 'premium', 'diesel', 'electric'].map((v) => (
                      <option key={v} value={v}>
                        {f.show(v)}
                      </option>
                    ))}
                  </select>
                )}
                <button
                  type="button"
                  disabled={!enabled || disabled}
                  onClick={() =>
                    void act(f.key, async () => {
                      const r = await apiPut<{ preference: StoredPreference }>(
                        `/account/preferences/${f.key}`,
                        { value },
                      );
                      replace(r.preference);
                      setDrafts((d) => ({ ...d, [f.key]: undefined }));
                    })
                  }
                >
                  Save
                </button>
                {stored && (
                  <button
                    type="button"
                    className="secondary"
                    disabled={disabled}
                    onClick={() =>
                      void act(f.key, async () => {
                        const r = await apiPatch<{ preference: StoredPreference }>(
                          `/account/preferences/${f.key}`,
                          { isActive: !stored.isActive },
                        );
                        replace(r.preference);
                      })
                    }
                  >
                    {stored.isActive ? 'Turn off' : 'Turn on'}
                  </button>
                )}
                {stored && (
                  <button
                    type="button"
                    className="secondary danger"
                    disabled={disabled}
                    onClick={() =>
                      void act(f.key, async () => {
                        await apiDelete(`/account/preferences/${f.key}`);
                        setSaved((list) => (list ?? []).filter((x) => x.key !== f.key));
                        setDrafts((d) => ({ ...d, [f.key]: undefined }));
                      })
                    }
                  >
                    Delete
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="muted small">
        Only these four settings are ever saved. Your requests, conversations and locations are not
        kept as preferences.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
