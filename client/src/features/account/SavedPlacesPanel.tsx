import { useState } from 'react';
import { ApiError, apiDelete, apiPatch, apiPost, type SavedPlace } from '../../api/client';
import { PlaceInput, type PickedPlace } from '../manual-planner/PlaceInput';

const LABEL_MAX = 40;
const MAX_PLACES = 20;

interface Props {
  places: SavedPlace[];
  /** Re-reads the list from the server after a change. */
  onChanged: () => void;
}

/**
 * Saved places (E03): Home, Work and named favourites, for signed-in users only.
 * Only Google's place ID and the user's own name are stored, never an address or
 * coordinates. A place is used only when the user picks it, or names it ("home",
 * "work", or a favourite's name) in an AI request; it is never used to guess.
 */
export function SavedPlacesPanel({ places, onChanged }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<'home' | 'work' | 'favorite' | null>(null);
  const [changing, setChanging] = useState<string | null>(null);
  const home = places.find((p) => p.kind === 'home');
  const work = places.find((p) => p.kind === 'work');
  const favourites = places.filter((p) => p.kind === 'favorite');

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'That did not work. Please try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: SavedPlace) {
    if (!window.confirm(`Delete the saved place “${p.label}”?`)) return;
    await run(() => apiDelete(`/account/places/${p.id}`));
  }

  async function rename(p: SavedPlace) {
    const label = window.prompt('New name for this place', p.label)?.trim();
    if (!label || label === p.label) return;
    await run(() => apiPatch(`/account/places/${p.id}`, { label }));
  }

  async function move(p: SavedPlace, place: PickedPlace | null) {
    if (!place) return;
    if (await run(() => apiPatch(`/account/places/${p.id}`, { placeId: place.placeId })))
      setChanging(null);
  }

  return (
    <section className="saved-places" aria-labelledby="places-title" data-testid="saved-places">
      <h2 id="places-title">Saved places</h2>
      <p className="muted small">
        Pick a saved place in any place field, or name it in your request (“take me home”). HariNav
        keeps only Google’s place ID and the name you choose; never an address or coordinates. Saved
        places are used only when you choose them, whether or not preference memory is on, and are
        deleted with your account data.
      </p>

      <ul className="saved-places__list">
        {[
          { kind: 'home' as const, label: 'Home', place: home },
          { kind: 'work' as const, label: 'Work', place: work },
        ].map(({ kind, label, place }) => (
          <li key={kind}>
            <strong>{label}</strong>{' '}
            {place ? (
              <>
                <span className="muted small">saved</span>{' '}
                <button type="button" className="link small" onClick={() => setChanging(place.id)}>
                  Change
                </button>{' '}
                <button type="button" className="link small" onClick={() => void remove(place)}>
                  Delete
                </button>
              </>
            ) : (
              <button
                type="button"
                className="link small"
                disabled={busy}
                onClick={() => setAdding(kind)}
              >
                Set {label.toLowerCase()}
              </button>
            )}
            {place && changing === place.id && (
              <PlaceInput
                label={`New location for ${label}`}
                value={null}
                onChange={(p) => void move(place, p)}
                autoFocus
              />
            )}
          </li>
        ))}
        {favourites.map((p) => (
          <li key={p.id}>
            <strong>★ {p.label}</strong>{' '}
            <button type="button" className="link small" onClick={() => void rename(p)}>
              Rename
            </button>{' '}
            <button type="button" className="link small" onClick={() => setChanging(p.id)}>
              Change place
            </button>{' '}
            <button type="button" className="link small" onClick={() => void remove(p)}>
              Delete
            </button>
            {changing === p.id && (
              <PlaceInput
                label={`New location for ${p.label}`}
                value={null}
                onChange={(x) => void move(p, x)}
                autoFocus
              />
            )}
          </li>
        ))}
      </ul>

      {places.length < MAX_PLACES ? (
        adding === null && (
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={() => setAdding('favorite')}
          >
            + Add a favourite
          </button>
        )
      ) : (
        <p className="field-hint">You can save up to {MAX_PLACES} places.</p>
      )}

      {adding && (
        <AddPlace
          kind={adding}
          busy={busy}
          onCancel={() => setAdding(null)}
          onAdd={async (body) => {
            if (await run(() => apiPost('/account/places', body))) setAdding(null);
          }}
        />
      )}

      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function AddPlace({
  kind,
  busy,
  onAdd,
  onCancel,
}: {
  kind: 'home' | 'work' | 'favorite';
  busy: boolean;
  onAdd: (body: object) => Promise<void>;
  onCancel: () => void;
}) {
  const [place, setPlace] = useState<PickedPlace | null>(null);
  const [label, setLabel] = useState('');
  const trimmed = label.trim();
  const labelOk =
    kind !== 'favorite' ||
    (trimmed.length >= 1 &&
      trimmed.length <= LABEL_MAX &&
      !/[<>\p{Cc}]/u.test(trimmed) &&
      !/^(home|work)$/i.test(trimmed));
  return (
    <div className="add-place">
      {kind === 'favorite' && (
        <label>
          Name
          <input
            type="text"
            value={label}
            maxLength={LABEL_MAX}
            placeholder="e.g. Gym"
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
      )}
      {kind === 'favorite' && /^(home|work)$/i.test(trimmed) && (
        <p className="field-hint field-hint--warn">Use the Home or Work slot for these.</p>
      )}
      <PlaceInput
        label={kind === 'home' ? 'Home' : kind === 'work' ? 'Work' : 'Place'}
        value={place}
        onChange={setPlace}
        placeholder="Search for a place or address"
      />
      <div className="button-row">
        <button
          type="button"
          className="primary"
          disabled={busy || !place || !labelOk}
          onClick={() =>
            void onAdd(
              kind === 'favorite'
                ? { kind, label: trimmed, placeId: place!.placeId }
                : { kind, placeId: place!.placeId },
            )
          }
        >
          Save place
        </button>
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
