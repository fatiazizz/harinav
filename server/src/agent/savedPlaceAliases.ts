import { mentionedIn, normalise } from './placeMatch.js';

/**
 * Explicit saved-place references in a request (E03), found by fixed rules, never
 * by the model: "take me home", "from work", "my favourite coffee shop". The model
 * never sees an address: only an opaque ref and the user's own label.
 */
export interface AliasPlace {
  kind: 'home' | 'work' | 'favorite';
  label: string;
  placeId: string;
}

// "home" as a destination or start, not part of a business name ("Home Depot").
const HOME =
  /\b(?:me|to|from|at|my|go|get|head|heading|back|drive|leave|leaving|toward|towards|then|and)\s+home\b(?!\s+(?:depot|hardware|goods|sense|store|furniture|centre|center|office|outfitters))/i;
// "work" as a place, not the verb ("to work out").
const WORK = /\b(?:to|from|at|my|for)\s+work\b(?!\s+out\b)/i;
// The whole request is just "home" or "work" (CP8-UAT-01: a place name alone is the destination).
const ALONE = (word: string) => new RegExp(`^\\s*(?:my\\s+)?${word}\\s*[.!]?\\s*$`, 'i');

export interface AliasResult {
  /** Saved places the request names explicitly. */
  named: AliasPlace[];
  /** Home or Work named in the request but not saved by this user. */
  missing: ('home' | 'work')[];
  /** Two or more saved favourites the same words could mean: the user is asked. */
  ambiguous: AliasPlace[] | null;
}

export function findAliases(text: string, saved: AliasPlace[]): AliasResult {
  const named: AliasPlace[] = [];
  const missing: ('home' | 'work')[] = [];
  for (const kind of ['home', 'work'] as const) {
    if (!(kind === 'home' ? HOME : WORK).test(text) && !ALONE(kind).test(text)) continue;
    const place = saved.find((p) => p.kind === kind);
    if (place) named.push(place);
    else missing.push(kind);
  }
  const favorites = saved.filter((p) => p.kind === 'favorite' && mentionedIn(p.label, text));
  // "gym" and "gym downtown" both found in "the gym downtown": which one is meant?
  const overlapping = favorites.filter((a) =>
    favorites.some((b) => a !== b && ` ${normalise(b.label)} `.includes(` ${normalise(a.label)} `)),
  );
  if (overlapping.length > 0) return { named, missing, ambiguous: favorites };
  return { named: [...named, ...favorites], missing, ambiguous: null };
}
