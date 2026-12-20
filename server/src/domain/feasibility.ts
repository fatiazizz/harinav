/**
 * Deadline feasibility (FR-22). Pure arithmetic on the backend's own ETA.
 * When a deadline cannot be met, the deadline is kept unchanged and the user
 * gets concrete alternatives to choose from.
 */

export const MIN_STOP_MINUTES = 5;

export interface FeasibilityStop {
  label: string;
  minutes: number;
  source: 'user' | 'estimated' | 'preference';
}

export type Alternative =
  | { kind: 'skip_stop'; stopIndex: number; label: string; savesStopMinutes: number }
  | { kind: 'shorten_stops'; savesStopMinutes: number }
  | { kind: 'later_deadline'; suggested: string };

export type Feasibility =
  | { status: 'no_deadline' }
  | { status: 'feasible'; deadline: string; spareMinutes: number }
  | {
      status: 'infeasible';
      deadline: string;
      shortByMinutes: number;
      alternatives: Alternative[];
    };

export function checkFeasibility(input: {
  eta: Date;
  deadline: Date | null;
  stops: FeasibilityStop[];
}): Feasibility {
  const { eta, deadline, stops } = input;
  if (!deadline) return { status: 'no_deadline' };
  const diffMinutes = (deadline.getTime() - eta.getTime()) / 60_000;
  if (diffMinutes >= 0) {
    return {
      status: 'feasible',
      deadline: deadline.toISOString(),
      spareMinutes: Math.floor(diffMinutes),
    };
  }
  const shortBy = Math.ceil(-diffMinutes);
  const alternatives: Alternative[] = [];

  // Skipping one stop saves at least its stop time (its detour is not counted,
  // so the real saving can only be larger; the route is recalculated if chosen).
  stops.forEach((s, i) => {
    if (s.minutes >= shortBy) {
      alternatives.push({
        kind: 'skip_stop',
        stopIndex: i,
        label: s.label,
        savesStopMinutes: s.minutes,
      });
    }
  });

  // Shortening every stop to the minimum.
  const reducible = stops.reduce((sum, s) => sum + Math.max(0, s.minutes - MIN_STOP_MINUTES), 0);
  if (stops.length > 0 && reducible >= shortBy) {
    alternatives.push({ kind: 'shorten_stops', savesStopMinutes: reducible });
  }

  // A later deadline: the ETA rounded up to the next 5 minutes.
  const fiveMin = 5 * 60_000;
  const suggested = new Date(Math.ceil(eta.getTime() / fiveMin) * fiveMin);
  alternatives.push({ kind: 'later_deadline', suggested: suggested.toISOString() });

  return {
    status: 'infeasible',
    deadline: deadline.toISOString(),
    shortByMinutes: shortBy,
    alternatives,
  };
}
