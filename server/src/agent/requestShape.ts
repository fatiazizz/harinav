import { normalise } from './placeMatch.js';

/**
 * CP8-UAT-04 / UAT-01: the shape of a request, decided by fixed rules, never by the model.
 *
 * In a navigation app a request that is only a place name ("avalon mall", "Signal Hill",
 * "home") means "take me there": the place is the destination and the trip starts at
 * the user's current location. A request that says anything about the trip's shape
 * ("from", "to", "stop", "via", a verb such as "drive") is left to the normal rules.
 */
const TRIP_WORDS = new Set([
  'from',
  'to',
  'toward',
  'towards',
  'via',
  'through',
  'then',
  'and',
  'stop',
  'stops',
  'start',
  'starting',
  'leave',
  'leaving',
  'depart',
  'departing',
  'origin',
  'destination',
  'take',
  'drive',
  'driving',
  'go',
  'going',
  'get',
  'head',
  'heading',
  'navigate',
  'route',
  'trip',
  'way',
  'by',
  'before',
  'after',
  'arrive',
  'minutes',
  'min',
  'hour',
  'hours',
  'pm',
  'am',
  'want',
  'need',
  'i',
  'we',
  'please',
  'with',
  'avoid',
  'no',
  'not',
]);

/** At most this many words: longer text is a sentence, not a place name. */
const MAX_WORDS = 6;

export function placeOnlyRequest(text: string): boolean {
  if (/[?!]/.test(text)) return false;
  const w = normalise(text).split(' ').filter(Boolean);
  if (w.length === 0 || w.length > MAX_WORDS) return false;
  return !w.some((x) => TRIP_WORDS.has(x));
}
