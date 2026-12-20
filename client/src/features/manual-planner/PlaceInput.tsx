import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, apiGet, type LatLng, type Suggestion } from '../../api/client';

/** A place the user picked from Google's suggestions. */
export interface PickedPlace {
  placeId: string;
  /** What the user typed: this is what trip history keeps (DEC-44). */
  label: string;
  /** Google's name: shown while planning only. */
  displayName: string;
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
}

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
}: Props) {
  const id = useId();
  const [text, setText] = useState(value?.displayName ?? '');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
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

  function pick(s: Suggestion) {
    const picked: PickedPlace = {
      placeId: s.placeId,
      label: text.trim().slice(0, 200) || s.mainText,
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
    if (!open || suggestions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a <= 0 ? suggestions.length - 1 : a - 1));
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      pick(suggestions[active]!);
    } else if (e.key === 'Escape') {
      setOpen(false);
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
          aria-expanded={open}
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
          onFocus={() => suggestions.length > 0 && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
        />
        {loading && <span className="place-input__spinner" aria-label="Searching" />}
      </div>
      {value && <div className="place-input__secondary">{value.secondaryText}</div>}
      {error && !value && <div className="field-hint field-hint--warn">{error}</div>}
      {open && suggestions.length > 0 && (
        <ul id={`${id}-list`} className="suggestions" role="listbox">
          {suggestions.map((s, i) => (
            <li
              key={s.placeId}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(s);
              }}
            >
              <strong>{s.mainText}</strong>
              <span>{s.secondaryText}</span>
            </li>
          ))}
          <li className="suggestions__attribution" aria-hidden="true">
            Powered by Google
          </li>
        </ul>
      )}
    </div>
  );
}
