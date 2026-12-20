import { describe, expect, it } from 'vitest';
import { repairStopOrder } from '../../src/agent/stopOrder.js';
import type { SaveTripArgs } from '../../src/agent/schemas.js';
import type { PlaceEntry } from '../../src/agent/tools.js';

const place = (
  n: number,
  category: string,
  alongKm: number,
  offKm: number,
  route = 'route:1',
): PlaceEntry => ({
  ref: `place:${n}`,
  placeId: `ChIJstoporder${String(n).padStart(3, '0')}`,
  name: `${category} ${n}`,
  address: 'x',
  location: { lat: 0, lng: 0 },
  types: [],
  via: 'search',
  along: { routeRef: route, category, alongM: alongKm * 1000, offM: offKm * 1000 },
});

const proposal = (refs: string[], categories = ['gas_station', 'coffee']): SaveTripArgs => ({
  origin: { ref: 'CURRENT_LOCATION', label: 'here' },
  stops: refs.map((ref, i) => ({
    ref,
    label: categories[i]!,
    category: categories[i] as 'coffee',
    user_minutes: null,
  })),
  destination: { ref: 'place:1', label: 'mall' },
  avoid_tolls: null,
  avoid_highways: null,
  deadline: null,
  departure: null,
  assumptions: [],
});

// The live case from 2026-12-20: gas near the end, café near the start.
const places = [
  { ...place(1, 'mall', 0, 0), via: 'geocode' as const, along: undefined },
  place(4, 'gas_station', 4.3, 0.3),
  place(5, 'gas_station', 4.2, 0.3),
  place(6, 'gas_station', 0.3, 0.4),
  place(8, 'gas_station', 2.1, 0.6),
  place(9, 'coffee', 1.5, 0),
  place(10, 'coffee', 3.9, 0),
  place(11, 'coffee', 3.5, 0.1),
];

describe('repairStopOrder', () => {
  it('keeps picks that already follow the route', () => {
    const r = repairStopOrder(proposal(['place:6', 'place:9']), places);
    expect(r.changed).toEqual([]);
    expect(r.stops.map((s) => s.ref)).toEqual(['place:6', 'place:9']);
  });

  it('replaces picks that double back with the least-detour combination in order', () => {
    const r = repairStopOrder(proposal(['place:4', 'place:9']), places);
    // gas at 0.3 km (0.4 off) then café at 1.5 km (0 off): total detour 0.4 km.
    expect(r.stops.map((s) => s.ref)).toEqual(['place:6', 'place:9']);
    expect(r.changed).toEqual([{ index: 0, from: 'gas_station 4', to: 'gas_station 6' }]);
    // Labels, categories and the user's minutes are untouched.
    expect(r.stops.map((s) => s.label)).toEqual(['gas_station', 'coffee']);
  });

  it('leaves the plan alone when a stop did not come from a search along the same route', () => {
    const other = [...places, place(20, 'coffee', 0.1, 0, 'route:2')];
    expect(repairStopOrder(proposal(['place:4', 'place:20']), other).changed).toEqual([]);
    expect(repairStopOrder(proposal(['place:4', 'place:1']), places).changed).toEqual([]);
  });

  it('leaves the plan alone when no ordered combination exists', () => {
    const few = [place(4, 'gas_station', 4.3, 0.3), place(9, 'coffee', 1.5, 0)];
    expect(repairStopOrder(proposal(['place:4', 'place:9']), few).changed).toEqual([]);
  });

  it('never uses one place twice for two stops of the same type', () => {
    const r = repairStopOrder(proposal(['place:10', 'place:9'], ['coffee', 'coffee']), places);
    expect(new Set(r.stops.map((s) => s.ref)).size).toBe(2);
    expect(r.stops.map((s) => s.ref)).toEqual(['place:9', 'place:10']);
  });

  it('never swaps a place the user picked themselves (CP4-07)', () => {
    // Gas 8 (2.1 km) then café 9 (1.5 km) doubles back. Unlocked, the repair would swap
    // the gas station for gas 6; the user chose gas 8, so only the café may change.
    expect(repairStopOrder(proposal(['place:8', 'place:9']), places).stops[0]!.ref).toBe('place:6');
    const chosen = places.map((p) => (p.ref === 'place:8' ? { ...p, chosenByUser: true } : p));
    const r = repairStopOrder(proposal(['place:8', 'place:9']), chosen);
    expect(r.stops.map((s) => s.ref)).toEqual(['place:8', 'place:10']);
  });

  it('leaves the plan alone when the user’s own pick leaves no ordered option', () => {
    const chosen = places.map((p) =>
      p.ref === 'place:4' || p.ref === 'place:9' ? { ...p, chosenByUser: true } : p,
    );
    expect(repairStopOrder(proposal(['place:4', 'place:9']), chosen).changed).toEqual([]);
  });
});
