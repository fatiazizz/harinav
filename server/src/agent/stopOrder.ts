import type { SaveTripArgs } from './schemas.js';
import type { PlaceEntry } from './tools.js';

/**
 * Keeps a multi-stop trip from doubling back (deterministic, no model call).
 *
 * The model picks one candidate per generic stop ("gas", "coffee") from searches
 * along the route. Picked one at a time, they can go backwards: a gas station
 * near the end, then a café near the start. When every stop came from such a
 * search on the same route and the picks go backwards, this chooses, from the
 * same verified candidates, the combination that keeps the user's order with the
 * least total detour. The order of the stops themselves never changes, and a
 * place the user picked themselves is never swapped (CP4-07).
 */
export function repairStopOrder(
  proposal: SaveTripArgs,
  places: PlaceEntry[],
): { stops: SaveTripArgs['stops']; changed: { index: number; from: string; to: string }[] } {
  const unchanged = { stops: proposal.stops, changed: [] };
  if (proposal.stops.length < 2) return unchanged;
  const picked = proposal.stops.map((s) => places.find((p) => p.ref === s.ref));
  const first = picked[0]?.along;
  if (!first || picked.some((p) => !p?.along || p.along.routeRef !== first.routeRef)) {
    return unchanged;
  }
  const along = (p: PlaceEntry) => p.along!.alongM;
  const inOrder = picked.every((p, i) => i === 0 || along(p!) >= along(picked[i - 1]!));
  if (inOrder) return unchanged;

  // Candidates for each stop: the same search (route and category) that gave the pick.
  const options = picked.map((p) =>
    p!.chosenByUser
      ? [p!]
      : places.filter(
          (c) =>
            c.along?.routeRef === p!.along!.routeRef && c.along.category === p!.along!.category,
        ),
  );
  // Smallest total detour with positions that never go backwards (at most 5 × 5 options).
  let best: { cost: number; choice: PlaceEntry[] } | null = null;
  const search = (i: number, prevAlong: number, cost: number, choice: PlaceEntry[]) => {
    if (best && cost >= best.cost) return;
    if (i === options.length) {
      best = { cost, choice: [...choice] };
      return;
    }
    for (const c of options[i]!) {
      if (along(c) < prevAlong || choice.includes(c)) continue;
      choice.push(c);
      search(i + 1, along(c), cost + c.along!.offM, choice);
      choice.pop();
    }
  };
  search(0, -Infinity, 0, []);
  if (!best) return unchanged;
  const choice = (best as { choice: PlaceEntry[] }).choice;

  const changed: { index: number; from: string; to: string }[] = [];
  const stops = proposal.stops.map((s, i) => {
    const c = choice[i]!;
    if (c.ref === s.ref) return s;
    changed.push({ index: i, ...describePair(picked[i]!, c) });
    return { ...s, ref: c.ref };
  });
  return { stops, changed };
}

/**
 * Names for a substitution note. Two different places can share a name (two
 * "FLO Charging Station"s), so the street part of the address is added then (R06).
 * Operational text only: it lives in the plan, never in history.
 */
export function describePair(from: PlaceEntry, to: PlaceEntry): { from: string; to: string } {
  if (from.name.trim().toLowerCase() !== to.name.trim().toLowerCase()) {
    return { from: from.name, to: to.name };
  }
  const street = (p: PlaceEntry) => p.address.split(',')[0]!.trim();
  const a = street(from);
  const b = street(to);
  return a && b && a !== b
    ? { from: `${from.name} on ${a}`, to: `${to.name} on ${b}` }
    : { from: `the first ${from.name} found`, to: `another ${to.name} further along the route` };
}
