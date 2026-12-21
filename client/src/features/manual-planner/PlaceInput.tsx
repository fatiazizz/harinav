import { useEffect, useId, useRef, useState } from 'react';
import {
  ApiError,
  apiGet,
  type LabelSource,
  type LatLng,
  type SavedPlace,
  type Suggestion,
} from '../../api/client';

/** A place the user picked from Google's suggestions. */
export interface PickedPlace {
  placeId: string;
  /** What the user typed: this is what trip history keeps (DEC-44). */
  label: string;
  /** Google's name: shown while planning only. */
  displayName: string;
  /** CP8-UAT-09: typed search text, a saved-place alias, or the AI request's words. */
  labelSource?: LabelSource;
  secondaryText: string;
  /** Approximate area (about 1 km), only when looked up; used to rank later suggestions. */
  area?: LatLng;
}

interface Props {
  label: string;
  value: PickedPlace | null;
  onChange: (place: PickedPlace | null) => void;
  bias?: LatLng | null;
  /** Look up the picked place's approximate area (one small paid call). */
  resolveArea?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
  /** E03: the user's saved places, offered first (no Google call to pick one). */
  savedPlaces?: SavedPlace[];
}

/** A row in the list: a saved place or a Google suggestion. */
type Item = { saved: SavedPlace } | { suggestion: Suggestion };

const DEBOUNCE_MS = 350;
const MIN_CHARS = 2;

/**
 * Place search with suggestions from our backend (which calls Google).
 * Requests are debounced and grouped into one autocomplete session per
 * selection to keep API usage (and cost) low.
 */
export function PlaceInput({
  label,
  value,
  onChange,
  bias,
  resolveArea,
  placeholder,
  autoFocus,
  savedPlaces = [],
}: Props) {
  const id = useId();
  const [text, setText] = useState(value?.displayName ?? '');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionToken = useRef<string>(crypto.randomUUID());
  const lastQuery = useRef('');
  const currentPick = useRef<string | null>(null);
  // Rounded to about 1 km: the same area never triggers a new search.
  const biasKey = bias ? `${bias.lat.toFixed(2)},${bias.lng.toFixed(2)}` : '';

  // Keep the box in sync when the parent replaces the value (e.g. reordering stops,
  // "Clear form", or copying the AI plan). A value cleared because the user is typing
  // keeps their text.
  const clearedByTyping = useRef(false);
  useEffect(() => {
    if (value) setText(value.displayName);
    else if (!clearedByTyping.current) {
      setText('');
      setSuggestions([]);
      setOpen(false);
    }
    clearedByTyping.current = false;
  }, [value]);

  useEffect(() => {
    const query = text.trim();
    // A search is identified by its text and the rounded area, compared by value.
    const searchKey = `${query}|${biasKey}`;
    if (value || query.length < MIN_CHARS || searchKey === lastQuery.current) {
      if (query.length < MIN_CHARS) setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      const params = new URLSearchParams({ q: query, sessionToken: sessionToken.current });
      if (biasKey) {
        const [lat, lng] = biasKey.split(',');
        params.set('lat', lat!);
        params.set('lng', lng!);
      }
      apiGet<{ suggestions: Suggestion[] }>(`/places/autocomplete?${params}`, controller.signal)
        .then((r) => {
          // Marked as done only once it succeeded, so a cancelled search is retried.
          lastQuery.current = searchKey;
          setSuggestions(r.suggestions);
          setError(r.suggestions.length === 0 ? 'No places found. Try different words.' : null);
          setOpen(true);
          setActive(-1);
        })
        .catch((e: unknown) => {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          setError(e instanceof ApiError ? e.message : 'Suggestions are not available.');
          setSuggestions([]);
        })
        .finally(() => setLoading(false));
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, value, biasKey]);

  const query = text.trim().toLowerCase();
  const savedMatches = value
    ? []
    : savedPlaces.filter((p) => !query || p.label.toLowerCase().includes(query)).slice(0, 5);
  const items: Item[] = [
    ...savedMatches.map((saved) => ({ saved })),
    ...(open ? suggestions.map((suggestion) => ({ suggestion })) : []),
  ];
  const showList = items.length > 0 && (open || (focused && savedMatches.length > 0));

  function pickSaved(p: SavedPlace) {
    // Only the place ID and the user's own name: no coordinates are stored or sent.
    onChange({
      placeId: p.placeId,
      label: p.label,
      labelSource: 'alias',
      displayName: p.label,
      secondaryText: 'Saved place',
    });
    currentPick.current = p.placeId;
    setText(p.label);
    setOpen(false);
    setFocused(false);
    setSuggestions([]);
    setError(null);
    lastQuery.current = '';
  }

  function pickItem(item: Item) {
    if ('saved' in item) pickSaved(item.saved);
    else pick(item.suggestion);
  }

  function pick(s: Suggestion) {
    const picked: PickedPlace = {
      placeId: s.placeId,
      label: text.trim().slice(0, 200) || s.mainText,
      labelSource: 'typed',
      displayName: s.mainText || s.secondaryText,
      secondaryText: s.secondaryText,
    };
    onChange(picked);
    currentPick.current = s.placeId;
    if (resolveArea) {
      // Ends this autocomplete session; a failure only means less relevant ranking.
      const params = new URLSearchParams({ sessionToken: sessionToken.current });
      apiGet<{ area: LatLng }>(`/places/${encodeURIComponent(s.placeId)}/area?${params}`)
        .then((r) => {
          if (currentPick.current === s.placeId) onChange({ ...picked, area: r.area });
        })
        .catch(() => undefined);
    }
    setText(s.mainText);
    setOpen(false);
    setSuggestions([]);
    setError(null);
    lastQuery.current = '';
    sessionToken.current = crypto.randomUUID(); // the selection ends this session
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!showList) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % items.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
    } else if (e.key === 'Enter' && active >= 0 && items[active]) {
      e.preventDefault();
      pickItem(items[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
      setFocused(false);
    }
  }

  return (
    <div className="place-input">
      <label htmlFor={id}>{label}</label>
      <div className="place-input__box">
        <input
          id={id}
          type="text"
          value={text}
          placeholder={placeholder}
          autoFocus={autoFocus}
          autoComplete="off"
          maxLength={120}
          role="combobox"
          aria-expanded={showList}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          onChange={(e) => {
            setText(e.target.value);
            currentPick.current = null;
            if (value) {
              clearedByTyping.current = true;
              onChange(null);
            }
          }}
          onKeyDown={onKeyDown}
          onFocus={() => {
            setFocused(true);
            if (suggestions.length > 0) setOpen(true);
          }}
          onBlur={() =>
            setTimeout(() => {
              setOpen(false);
              setFocused(false);
            }, 150)
          }
        />
        {loading && <span className="place-input__spinner" aria-label="Searching" />}
      </div>
      {value && <div className="place-input__secondary">{value.secondaryText}</div>}
      {error && !value && <div className="field-hint field-hint--warn">{error}</div>}
      {showList && (
        <ul id={`${id}-list`} className="suggestions" role="listbox">
          {items.map((item, i) => (
            <li
              key={'saved' in item ? `saved-${item.saved.id}` : item.suggestion.placeId}
              role="option"
              aria-selected={i === active}
              className={`${i === active ? 'active' : ''}${'saved' in item ? ' saved' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault();
                pickItem(item);
              }}
            >
              {'saved' in item ? (
                <>
                  <strong>★ {item.saved.label}</strong>
                  <span>Saved place</span>
                </>
              ) : (
                <>
                  <strong>{item.suggestion.mainText}</strong>
                  <span>{item.suggestion.secondaryText}</span>
                </>
              )}
            </li>
          ))}
          {open && suggestions.length > 0 && (
            <li className="suggestions__attribution" aria-hidden="true">
              Powered by Google
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
