import { describe, expect, it } from 'vitest';
import {
  checkChoice,
  distinctPlaces,
  groundedIn,
  isKindOnly,
  matchStrength,
  plausibleNearby,
} from '../../src/agent/placeMatch.js';

// Synthetic places (CP7 review R01, R11). No real user data.
const at = (lat: number, lng: number) => ({ lat, lng });
const place = (
  name: string,
  address = 'Somewhere, NL',
  types: string[] = [],
  loc = at(47.56, -52.71),
) => ({
  name,
  address,
  types,
  location: loc,
});
const HERE = at(47.57, -52.73);

describe('match strength: result count is not match quality (R11)', () => {
  it('an unrelated single result is weak', () => {
    expect(
      matchStrength('Zorvex Shopping Centre', place('Torbay Road Mall', '141 Torbay Rd')),
    ).toBe('weak');
  });
  it('the same name is strong; kind words may differ ("mall" ~ "shopping centre")', () => {
    expect(matchStrength('Avalon Mall', place('Avalon Mall'))).toBe('strong');
    expect(matchStrength('Village Mall', place('Village Shopping Centre'))).toBe('strong');
  });
  it('a different kind of place sharing a word is weak ("Torbay Beach" ≠ "Torbay Road Mall")', () => {
    expect(
      matchStrength('Torbay Beach', place('Torbay Road Mall', '141 Torbay Rd', ['shopping_mall'])),
    ).toBe('weak');
  });
  it('ordinary spelling mistakes are tolerated', () => {
    expect(matchStrength('Avlon Mall', place('Avalon Mall'))).toBe('strong');
    expect(matchStrength('torbey beach', place('Torbay Beach'))).toBe('strong');
  });
  it('a longer official name containing the words is strong', () => {
    expect(matchStrength('Signal Hill', place('Signal Hill National Historic Site'))).toBe(
      'strong',
    );
  });
  it('city and street words may come from the address', () => {
    expect(
      matchStrength(
        "Avalon Mall St. John's",
        place('Avalon Mall', "48 Kenmount Rd, St. John's, NL"),
      ),
    ).toBe('strong');
    expect(matchStrength('48 Kenmount Road', place('48 Kenmount Rd', "St. John's, NL"))).toBe(
      'strong',
    );
  });
  it('numbers must match exactly', () => {
    expect(matchStrength('48 Kenmount Road', place('49 Kenmount Rd'))).toBe('weak');
  });
});

describe('vague names and sub-places', () => {
  it('"the mall" names only a kind of place', () => {
    expect(isKindOnly('the mall')).toBe(true);
    expect(isKindOnly('Avalon Mall')).toBe(false);
  });
  it('a food court of a mall is not a separate candidate; same-named branches are', () => {
    const list = [
      place('Avalon Mall'),
      place('Avalon Mall Food Court'),
      place('Tim Hortons', 'Water St', [], at(47.56, -52.71)),
      place('Tim Hortons', 'Topsail Rd', [], at(47.52, -52.79)),
    ];
    expect(distinctPlaces(list).map((p) => p.name)).toEqual([
      'Avalon Mall',
      'Tim Hortons',
      'Tim Hortons',
    ]);
  });
  it('a bus stop named after a place is not that place (live CP7-review finding)', () => {
    // Google returned the mall and the "Avalon Mall" bus stop, 81 m apart.
    const mall = place('Avalon Mall', '48 Kenmount Rd', ['shopping_mall'], at(47.5606, -52.7498));
    const stop = place(
      'Avalon Mall',
      'A1B',
      ['bus_stop', 'transit_station'],
      at(47.5612, -52.7505),
    );
    expect(distinctPlaces([mall, stop])).toEqual([mall]);
    expect(distinctPlaces([stop, mall])).toEqual([mall]);
    expect(
      checkChoice({
        userWords: 'Avalon Mall',
        chosen: stop,
        results: [mall, stop],
        from: HERE,
        pickedByUser: false,
      }).ok,
    ).toBe(true);
  });
  it('same name within a few hundred metres is one site; the first result is kept', () => {
    const a = place('Signal Hill', 'Signal Hill Rd', ['tourist_attraction'], at(47.5701, -52.6819));
    const b = place('Signal Hill', 'St. John’s', ['park'], at(47.5712, -52.6825));
    expect(distinctPlaces([a, b])).toEqual([a]);
  });
  it('a bus stop alone is still a result (nothing else to prefer)', () => {
    const stop = place('Avalon Mall', 'A1B', ['bus_stop'], at(47.5612, -52.7505));
    expect(distinctPlaces([stop])).toEqual([stop]);
  });
  it('far-away results are not plausible for a vague local name', () => {
    const near = place('Airport A', '', [], at(47.61, -52.75));
    const far = place('Airport B', '', [], at(48.95, -54.57));
    expect(plausibleNearby([near, far], HERE)).toEqual([near]);
  });
});

describe('checkChoice', () => {
  const avalon = place('Avalon Mall', '48 Kenmount Rd', ['shopping_mall'], at(47.5607, -52.7525));
  const village = place(
    'Village Shopping Centre',
    '430 Topsail Rd',
    ['shopping_mall'],
    at(47.5321, -52.7537),
  );
  const torbayRoad = place(
    'Torbay Road Mall',
    '141 Torbay Rd',
    ['shopping_mall'],
    at(47.5866, -52.7101),
  );

  it('multiple plausible destinations for a vague name: ask (R01)', () => {
    const r = checkChoice({
      userWords: 'the mall',
      chosen: avalon,
      results: [avalon, village, torbayRoad],
      from: HERE,
      pickedByUser: false,
    });
    expect(r).toMatchObject({ ok: false, reason: 'ambiguous' });
    expect(r.ok === false && r.options).toHaveLength(3);
  });
  it('a vague name with only one place nearby is accepted', () => {
    expect(
      checkChoice({
        userWords: 'the mall',
        chosen: avalon,
        results: [avalon],
        from: HERE,
        pickedByUser: false,
      }).ok,
    ).toBe(true);
  });
  it('a single unrelated result is "no exact match", offered only as a suggestion (R11)', () => {
    const r = checkChoice({
      userWords: 'Zorvex Shopping Centre',
      chosen: torbayRoad,
      results: [torbayRoad],
      from: HERE,
      pickedByUser: false,
    });
    expect(r).toMatchObject({ ok: false, reason: 'no_match', options: [torbayRoad] });
  });
  it('a strong exact match among other results is accepted', () => {
    expect(
      checkChoice({
        userWords: 'Avalon Mall',
        chosen: avalon,
        results: [avalon, village],
        from: HERE,
        pickedByUser: false,
      }).ok,
    ).toBe(true);
  });
  it('choosing a weak result when a strong one exists asks (similar names)', () => {
    const r = checkChoice({
      userWords: 'Avalon Mall',
      chosen: village,
      results: [avalon, village],
      from: HERE,
      pickedByUser: false,
    });
    expect(r).toMatchObject({ ok: false, reason: 'ambiguous', options: [avalon] });
  });
  it('two branches with the user\u2019s words: ask which one', () => {
    const a = place('Tim Hortons', 'Kenmount Rd', [], at(47.5615, -52.7531));
    const b = place('Tim Hortons', 'Water St', [], at(47.5649, -52.7066));
    expect(
      checkChoice({
        userWords: 'Tim Hortons',
        chosen: a,
        results: [a, b],
        from: HERE,
        pickedByUser: false,
      }),
    ).toMatchObject({ ok: false, reason: 'ambiguous' });
  });
  it('the user\u2019s own explicit pick of an alternative is never second-guessed', () => {
    expect(
      checkChoice({
        userWords: 'Zorvex Shopping Centre',
        chosen: torbayRoad,
        results: [torbayRoad],
        from: HERE,
        pickedByUser: true,
      }).ok,
    ).toBe(true);
  });
});

describe('groundedIn: names the model supplied itself', () => {
  it('a specific name the user never wrote is not grounded', () => {
    expect(groundedIn('Avalon Mall', 'head to the mall, and I need gas on the way')).toBe(false);
  });
  it('the user\u2019s words, typos and glued words are grounded', () => {
    expect(groundedIn('Torbay Beach', 'tget me to the torbay beach')).toBe(true);
    expect(groundedIn('Avalon Mall', 'take me to avlon mall')).toBe(true);
    expect(groundedIn('ice cream', 'i want to take icecream on my way')).toBe(true);
  });
});
