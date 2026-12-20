import type { TimeSpec } from './deadline.js';

/**
 * Reads an arrival deadline from the user's own words, deterministically (R02).
 *
 * Used only to carry the deadline into the manual planner when the AI planner
 * stopped before proposing a plan, so the user does not have to type it again.
 * It is deliberately strict: when the words are unclear (e.g. "by 5", no am/pm),
 * or more than one deadline is mentioned, it returns null and the user sets the
 * deadline in the form. The manual planner shows it and the user can change it.
 */
const UNIT = String.raw`(minutes?|mins?|hours?|hrs?|h)\b`;
const CLOCK = new RegExp(
  String.raw`\b(?:by|before|no later than|until|for)\s+(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?(?=[\s,.!?;]|$)`,
  'gi',
);
const RELATIVE = new RegExp(
  String.raw`\b(?:there|arrive|arriving|get there|be there)?\s*(?:in|within)\s+(\d{1,4})\s*${UNIT}`,
  'gi',
);
const DURATION = new RegExp(
  String.raw`\b(?:take|takes|taking|last|lasts|be)\s+(?:no more than|not more than|less than|under|at most|max(?:imum)?(?: of)?)\s+(\d{1,4})\s*${UNIT}`,
  'gi',
);

const MAX_MINUTES = 1440;

function minutesOf(n: string, unit: string): number | null {
  const value = Number(n) * (/^h/i.test(unit) ? 60 : 1);
  return Number.isInteger(value) && value >= 1 && value <= MAX_MINUTES ? value : null;
}

export function deadlineFromText(text: string): TimeSpec | null {
  const found: TimeSpec[] = [];
  const durationSpans: [number, number][] = [];

  for (const m of text.matchAll(DURATION)) {
    const minutes = minutesOf(m[1]!, m[2]!);
    durationSpans.push([m.index, m.index + m[0].length]);
    if (minutes) found.push({ kind: 'duration', minutes });
  }
  for (const m of text.matchAll(RELATIVE)) {
    const at = m.index + m[0].length;
    if (durationSpans.some(([a, b]) => at > a && at <= b)) continue;
    const minutes = minutesOf(m[1]!, m[2]!);
    if (minutes) found.push({ kind: 'relative', minutes });
  }
  const tomorrow = /\btomorrow\b/i.test(text);
  for (const m of text.matchAll(CLOCK)) {
    let hour = Number(m[1]);
    const minute = m[2] ? Number(m[2]) : 0;
    const meridiem = m[3]?.toLowerCase().replace(/[^ap]/g, '');
    if (minute > 59) continue;
    if (meridiem) {
      if (hour < 1 || hour > 12) continue;
      if (meridiem === 'p' && hour !== 12) hour += 12;
      if (meridiem === 'a' && hour === 12) hour = 0;
    } else if (!(m[2] && hour >= 13 && hour <= 23)) {
      // "by 5" or "by 5:30" could be morning or evening: leave it to the user.
      continue;
    }
    const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    found.push({ kind: 'clock', time, day: tomorrow ? 'tomorrow' : 'today' });
  }
  // One clear deadline only; several (or none) means the user decides in the form.
  return found.length === 1 ? found[0]! : null;
}
