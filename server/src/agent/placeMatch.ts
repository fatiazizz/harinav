import { haversineMeters } from '../domain/geo.js';
import type { LatLng } from '../integrations/maps/types.js';

/**
 * Deterministic destination checks (CP7 review R11, R01). The model chooses
 * places, but whether a chosen place really is what the user named is decided
 * here, by rules, never by the model:
 *
 * - A result count says nothing about match quality: one search result whose
 *   name has nothing to do with the user's words ("Zorvex Shopping Centre" →
 *   "Torbay Road Mall") is not a match.
 * - A vague name ("the mall", "the beach") with several different real places
 *   nearby is ambiguous: the user is asked; the closest one is not picked.
 * - Ordinary typos are tolerated ("Avlon Mall" matches "Avalon Mall").
 *
 * No place names, cities or test phrases are hard-coded: only common English
 * words for kinds of places, street abbreviations, and spelling distance.
 */

/** Words that carry no identity ("the", "to", "my"…). */
const STOP_WORDS = new Set([
  'the',
  'a',
  'an',
  'to',
  'my',
  'our',
  'of',
  'at',
  'in',
  'on',
  'near',
  'by',
  'me',
  'please',
  'and',
  'for',
  'some',
  'any',
  'nearest',
  'closest',
  'local',
  'that',
  'this',
  'there',
]);

/**
 * Words for a kind of place, not a particular one. Words in one group can stand in
 * for each other ("mall" ~ "shopping centre"), because that is how places are named.
 */
const KIND_GROUPS: string[][] = [
  ['mall', 'shopping', 'centre', 'plaza', 'shops', 'outlet', 'outlets', 'galleria'],
  ['beach', 'cove', 'shore', 'bay'],
  ['park', 'garden', 'gardens', 'trail', 'playground'],
  ['airport', 'airfield', 'terminal', 'international'],
  ['hospital', 'clinic', 'medical', 'health'],
  ['station', 'terminal', 'depot'],
  ['store', 'shop', 'market', 'supermarket', 'grocery', 'mart'],
  ['restaurant', 'diner', 'grill', 'bistro', 'eatery'],
  ['cafe', 'coffee', 'espresso'],
  ['university', 'college', 'campus', 'school', 'academy'],
  ['library'],
  ['museum', 'gallery'],
  ['church', 'cathedral', 'basilica', 'chapel'],
  ['hotel', 'inn', 'motel', 'lodge', 'resort'],
  ['stadium', 'arena', 'centre', 'field'],
  ['gym', 'fitness', 'ymca'],
  ['cinema', 'theatre', 'movies'],
  ['downtown', 'city', 'centre'],
  ['harbour', 'port', 'pier', 'wharf', 'marina'],
  ['lake', 'pond', 'river'],
  ['office', 'building', 'tower'],
  ['bank', 'atm'],
  ['pharmacy', 'drugstore', 'drug'],
  ['gas', 'fuel', 'petrol', 'gasoline'],
];
const KIND_WORDS = new Set(KIND_GROUPS.flat());

/** Spelling variants that should compare equal. */
const ALIASES: Record<string, string> = {
  center: 'centre',
  ctr: 'centre',
  theater: 'theatre',
  harbor: 'harbour',
  rd: 'road',
  ave: 'avenue',
  av: 'avenue',
  dr: 'drive',
  blvd: 'boulevard',
  hwy: 'highway',
  pkwy: 'parkway',
  ln: 'lane',
  cres: 'crescent',
  pl: 'place',
  sq: 'square',
  mt: 'mount',
  street: 'st',
  saint: 'st',
  ste: 'st',
  intl: 'international',
  // Provinces, states and countries are written both ways in addresses.
  newfoundland: 'nl',
  labrador: 'nl',
  nfld: 'nl',
  ontario: 'on',
  quebec: 'qc',
  usa: 'us',
};

export function normalise(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Identity-bearing words of a text, with aliases applied. */
export function words(s: string): string[] {
  return normalise(s)
    .split(' ')
    .map((w) => ALIASES[w] ?? w)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/** Same word, allowing ordinary typos in longer words (never in numbers). */
function sameWord(q: string, c: string): boolean {
  if (q === c) return true;
  if (/\d/.test(q) || /\d/.test(c)) return false;
  const allowed = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
  return allowed > 0 && Math.abs(q.length - c.length) <= allowed && editDistance(q, c) <= allowed;
}

function kindMatch(q: string, candidateWords: string[]): boolean {
  return KIND_GROUPS.some((g) => g.includes(q) && candidateWords.some((c) => g.includes(c)));
}

/** True when the text names only a kind of place ("the mall", "a beach"). */
export function isKindOnly(text: string): boolean {
  const w = words(text);
  return w.length > 0 && w.every((x) => KIND_WORDS.has(x));
}

/**
 * Glued words in the request ("icecream", "torbaybeach") still count, so the
 * user's text is compared both with and without spaces.
 */
export function mentionedIn(text: string, userText: string): boolean {
  const u = normalise(userText);
  const t = normalise(text);
  if (t.length === 0) return false;
  return ` ${u} `.includes(` ${t} `) || u.replace(/ /g, '').includes(t.replace(/ /g, ''));
}

export interface MatchablePlace {
  name: string;
  address: string;
  types: string[];
  location: LatLng;
}

/**
 * 'strong' when every word the user used for the place is found in the place's
 * name, address or type (kind words may be satisfied by a word of the same kind),
 * and at least one identity-bearing word is in the name itself. Otherwise 'weak'.
 */
export function matchStrength(text: string, place: MatchablePlace): 'strong' | 'weak' {
  const q = words(text);
  if (q.length === 0) return 'weak';
  const nameWords = words(place.name);
  const all = [
    ...nameWords,
    ...words(place.address),
    ...place.types.flatMap((t) => t.split('_')).map((w) => ALIASES[w] ?? w),
  ];
  const found = (w: string, pool: string[]) =>
    pool.some((c) => sameWord(w, c)) || (KIND_WORDS.has(w) && kindMatch(w, pool));
  if (!q.every((w) => found(w, all))) return 'weak';
  const identity = q.filter((w) => !KIND_WORDS.has(w));
  if (identity.length === 0) return 'strong';
  return identity.some((w) => found(w, nameWords)) ? 'strong' : 'weak';
}

/**
 * 'exact' when every identity word the user used is a word of the place's name as
 * written (no typo allowance): the only kind of match the backend may confirm on the
 * user's behalf. A typo match ("zorvex" ~ "Zorvexa") is real but is confirmed by the
 * user (CP8-UAT-04).
 */
export function exactMatch(text: string, place: MatchablePlace): boolean {
  if (matchStrength(text, place) !== 'strong') return false;
  const nameWords = words(place.name);
  const identity = words(text).filter((w) => !KIND_WORDS.has(w));
  return identity.every((w) => nameWords.includes(w));
}

/**
 * True when a result shares anything with the user's words: an identity word
 * (typos allowed) in its name or address, or, for words that name only a kind of
 * place, a word of the same kind. A result sharing nothing is unrelated and is never
 * offered, not even as a suggestion (CP8-UAT-04).
 */
export function relatedTo(text: string, place: MatchablePlace): boolean {
  const q = words(text);
  const pool = [
    ...words(place.name),
    ...words(place.address),
    ...place.types.flatMap((t) => t.split('_')).map((w) => ALIASES[w] ?? w),
  ];
  const identity = q.filter((w) => !KIND_WORDS.has(w));
  if (identity.some((w) => pool.some((c) => sameWord(w, c)))) return true;
  return q.some((w) => KIND_WORDS.has(w) && kindMatch(w, pool));
}

/** Same name, this close together: one site (e.g. a mall and its own entrance). */
const SAME_SITE_M = 300;
const TRANSIT = new Set([
  'bus_stop',
  'transit_stop',
  'transit_station',
  'train_station',
  'subway_station',
]);
const transitOnly = (p: MatchablePlace) =>
  p.types.length > 0 &&
  p.types.every((t) => TRANSIT.has(t) || t === 'point_of_interest' || t === 'establishment');

/**
 * Search results that are the same place twice: a transit stop named after a place
 * (the "Avalon Mall" bus stop) when the place itself is among the results, and
 * results with the same name within a few hundred metres (one site; the first, as
 * ranked by Google, is kept). Branches with the same name further apart are kept.
 * Applied to every place search before the model sees the results.
 */
export function withoutTwins<T extends MatchablePlace>(places: T[]): T[] {
  const names = places.map((p) => normalise(p.name));
  return places.filter((p, i) => {
    const twins = places
      .map((q, j) => ({ q, j }))
      .filter(({ j }) => j !== i && names[j] === names[i]);
    if (transitOnly(p) && twins.some(({ q }) => !transitOnly(q))) return false;
    return !twins.some(
      ({ q, j }) =>
        j < i &&
        !(transitOnly(q) && !transitOnly(p)) &&
        haversineMeters(q.location, p.location) <= SAME_SITE_M,
    );
  });
}

/**
 * The genuinely different places among search results: twins removed (above), and a
 * result that is only part of another (a food court, entrance or parking lot of the
 * same mall: its name contains the other result's name) dropped.
 */
export function distinctPlaces<T extends MatchablePlace>(places: T[]): T[] {
  const kept = withoutTwins(places);
  const names = kept.map((p) => normalise(p.name));
  return kept.filter(
    (_, i) =>
      !names.some(
        (other, j) =>
          j !== i && other !== '' && other !== names[i] && ` ${names[i]} `.includes(` ${other} `),
      ),
  );
}

/** For a vague name: results too far away to be what the user meant on a local drive. */
const NEARBY_FLOOR_M = 25_000;
const NEARBY_FACTOR = 3;

export function plausibleNearby<T extends MatchablePlace>(places: T[], from: LatLng | null): T[] {
  if (!from || places.length < 2) return places;
  const d = places.map((p) => haversineMeters(from, p.location));
  const limit = Math.max(NEARBY_FLOOR_M, NEARBY_FACTOR * Math.min(...d));
  return places.filter((_, i) => d[i]! <= limit);
}

export type PlaceCheck<T> =
  | { ok: true }
  | { ok: false; reason: 'ambiguous'; options: T[] }
  | { ok: false; reason: 'no_match'; options: T[] };

/**
 * Checks that `chosen` is what the user meant by `userWords`, given every result
 * of the search(es) it came from. Places the user picked themselves pass.
 */
export function checkChoice<T extends MatchablePlace>(input: {
  userWords: string;
  chosen: T;
  results: T[];
  from: LatLng | null;
  pickedByUser: boolean;
}): PlaceCheck<T> {
  if (input.pickedByUser) return { ok: true };
  const results = input.results.includes(input.chosen)
    ? input.results
    : [input.chosen, ...input.results];
  if (isKindOnly(input.userWords)) {
    // "the mall": every distinct nearby result is a real candidate.
    const options = plausibleNearby(distinctPlaces(results), input.from);
    return options.length <= 1 ? { ok: true } : { ok: false, reason: 'ambiguous', options };
  }
  if (matchStrength(input.userWords, input.chosen) === 'weak') {
    const strong = results.filter((p) => matchStrength(input.userWords, p) === 'strong');
    // Real alternatives are offered only as suggestions; unrelated results never are.
    const related = results.filter((p) => relatedTo(input.userWords, p));
    const options = distinctPlaces(strong.length ? strong : related).slice(0, 5);
    return { ok: false, reason: strong.length ? 'ambiguous' : 'no_match', options };
  }
  const strong = distinctPlaces(
    results.filter((p) => matchStrength(input.userWords, p) === 'strong'),
  );
  return strong.length <= 1 ? { ok: true } : { ok: false, reason: 'ambiguous', options: strong };
}

/**
 * True when the identity words of `text` come from what the user wrote (typos
 * allowed), so a name the model supplied on its own ("Avalon Mall" for "the mall")
 * is not mistaken for the user's choice.
 */
export function groundedIn(text: string, userText: string): boolean {
  if (mentionedIn(text, userText)) return true;
  const user = words(userText);
  const glued = normalise(userText).replace(/ /g, '');
  const identity = words(text).filter((w) => !KIND_WORDS.has(w));
  const check = identity.length > 0 ? identity : words(text);
  return (
    check.length > 0 && check.every((w) => user.some((u) => sameWord(w, u)) || glued.includes(w))
  );
}
