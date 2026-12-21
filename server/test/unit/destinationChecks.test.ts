import { describe, expect, it } from 'vitest';
import { runPlanning, userFacing, type RunInput } from '../../src/agent/orchestrator.js';
import { emptyState } from '../../src/agent/tools.js';
import { FixtureMaps } from '../../eval/fixtureMaps.js';
import {
  ScriptedModel,
  call,
  final,
  proposal,
  toolResult,
  tools,
} from '../helpers/scriptedModel.js';

/**
 * CP7 review regressions R01, R03, R10, R11: the backend, not the model, decides
 * whether a chosen place is what the user meant. Scripted model + fixture maps.
 */
const NOW = new Date('2026-12-20T16:00:00Z');
const GPS = { lat: 47.5734, lng: -52.7329 };

function run(model: ScriptedModel, text: string, over: Partial<RunInput> = {}) {
  return runPlanning({
    mode: { kind: 'initial', text },
    userText: text,
    timeZone: 'America/St_Johns',
    currentLocation: GPS,
    state: emptyState(),
    model,
    maps: new FixtureMaps(),
    now: () => NOW,
    ...over,
  });
}
const route = (dest = 'place:1') =>
  call('compute_route', {
    origin: 'CURRENT_LOCATION',
    stops: [],
    destination: dest,
    avoid_tolls: null,
    avoid_highways: null,
  });

describe('R11: a fictional destination is never replaced by a real one', () => {
  const ZORVEX = 'Take me to Zorvex Shopping Centre from my current location.';
  const geocode = call('geocode_place', {
    query: 'Zorvex Shopping Centre',
    near: 'CURRENT_LOCATION',
  });

  it('the model sees that the only result does not match the name', async () => {
    const model = new ScriptedModel([
      tools(geocode),
      (msgs) => {
        const r = toolResult(msgs, geocode.id) as {
          candidates: { name_matches_query: boolean }[];
          note: string;
        };
        expect(r.candidates[0]!.name_matches_query).toBe(false);
        expect(r.note).toMatch(/No candidate name matches/);
        return final({
          kind: 'clarification',
          message:
            'I couldn\u2019t find an exact match for "Zorvex Shopping Centre". Did you mean Torbay Road Mall?',
          candidate_refs: ['place:1'],
        });
      },
    ]);
    const out = await run(model, ZORVEX);
    // The CP4 "only one match" correction no longer overrides this question.
    expect(out.status).toBe('awaiting_clarification');
  });

  it('a plan to the unrelated place is stopped before any route is computed', async () => {
    const maps = new FixtureMaps();
    const model = new ScriptedModel([
      tools(geocode),
      tools(
        call(
          'save_trip',
          proposal({ destination: { ref: 'place:1', label: 'Zorvex Shopping Centre' } }),
        ),
      ),
    ]);
    const out = await run(model, ZORVEX, { maps });
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.question).toMatch(/couldn't find an exact match for “Zorvex Shopping Centre”/);
    expect(out.candidates.map((c) => c.name)).toEqual(['Torbay Road Mall']);
    expect(maps.calls.filter((c) => c.method === 'computeRoute')).toHaveLength(0);
  });

  it('the user may still explicitly pick the suggested alternative', async () => {
    const state = emptyState();
    const model = new ScriptedModel([
      tools(geocode),
      tools(
        call(
          'save_trip',
          proposal({ destination: { ref: 'place:1', label: 'Zorvex Shopping Centre' } }),
        ),
      ),
    ]);
    await run(model, ZORVEX, { state });
    // The app marks a tapped candidate as the user's own choice.
    state.places[0]!.chosenByUser = true;
    const model2 = new ScriptedModel([
      tools(
        call(
          'save_trip',
          proposal({ destination: { ref: 'place:1', label: 'Zorvex Shopping Centre' } }),
        ),
      ),
    ]);
    const out = await runPlanning({
      mode: { kind: 'clarify', question: 'q', answer: 'I choose place:1.' },
      userText: ZORVEX,
      timeZone: 'America/St_Johns',
      currentLocation: GPS,
      state,
      model: model2,
      maps: new FixtureMaps(),
      now: () => NOW,
    });
    expect(out.status).toBe('awaiting_confirmation');
  });

  it('no search results at all: a clear "not found" failure, no guess', async () => {
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'Qwxyz Plaza', near: 'CURRENT_LOCATION' })),
      final({
        kind: 'cannot_plan',
        message: 'No exact match was found for "Qwxyz Plaza".',
        candidate_refs: [],
      }),
    ]);
    const out = await run(model, 'take me to Qwxyz Plaza');
    expect(out).toMatchObject({ status: 'failed', code: 'cannot_plan' });
  });
});

describe('R01: a vague destination with several real places is always a question', () => {
  const TEXT = 'take me to the mall. i want to take icecream on my way and full gas.';
  it('the model picking the first mall is overridden by a question with all malls', async () => {
    const maps = new FixtureMaps();
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'the mall', near: 'CURRENT_LOCATION' })),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'the mall' } }))),
    ]);
    const out = await run(model, TEXT, { maps });
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.candidates.map((c) => c.name)).toEqual([
      'Avalon Mall',
      'Village Shopping Centre',
      'Churchill Square',
    ]);
    expect(maps.calls.filter((c) => c.method === 'computeRoute')).toHaveLength(0);
  });

  it('the model narrowing "the mall" to a specific mall on its own is caught too', async () => {
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'the mall' } }))),
    ]);
    const out = await run(model, TEXT);
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.candidates.length).toBeGreaterThan(1);
  });

  it('after the user answers, the chosen mall is accepted (no second question)', async () => {
    const state = emptyState();
    await run(
      new ScriptedModel([
        tools(call('geocode_place', { query: 'the mall', near: 'CURRENT_LOCATION' })),
        tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'the mall' } }))),
      ]),
      TEXT,
      { state },
    );
    const out = await runPlanning({
      mode: { kind: 'clarify', question: 'Which mall?', answer: 'the second one' },
      userText: `${TEXT}\nthe second one`,
      timeZone: 'America/St_Johns',
      currentLocation: GPS,
      state,
      model: new ScriptedModel([
        tools(call('save_trip', proposal({ destination: { ref: 'place:2', label: 'the mall' } }))),
      ]),
      maps: new FixtureMaps(),
      now: () => NOW,
    });
    expect(out.status).toBe('awaiting_confirmation');
  });

  it('a strong exact name is planned without a question', async () => {
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
      tools(call('save_trip', proposal())),
    ]);
    expect((await run(model, 'Take me to Avalon Mall')).status).toBe('awaiting_confirmation');
  });
});

describe('R10: workflow completion after the route is known', () => {
  const geocode = call('geocode_place', { query: 'Torbay Beach', near: 'CURRENT_LOCATION' });
  for (const text of [
    'tget me to the torbay beach',
    'take me to the torbay beach',
    'get me to the torbay beach',
    'pls drive me 2 torbay beach',
  ]) {
    it(`"${text}": the UAT failure sequence still ends in a plan`, async () => {
      const model = new ScriptedModel([
        tools(geocode),
        // The recorded UAT run: an unnecessary confirmation question…
        final({
          kind: 'clarification',
          message: 'I found one match for "Torbay Beach". Do you want me to plan the drive there?',
          candidate_refs: ['place:1'],
        }),
        tools(route()),
        // …then giving up after the route was found.
        final({
          kind: 'cannot_plan',
          message: 'I can\u2019t complete the required save_trip step here.',
          candidate_refs: [],
        }),
        (msgs) => {
          const last = msgs.at(-1)!;
          expect(last.role === 'user' && last.content).toMatch(/Do not give up/);
          return tools(
            call('save_trip', proposal({ destination: { ref: 'place:1', label: 'torbay beach' } })),
          );
        },
      ]);
      const out = await run(model, text);
      expect(out.status).toBe('awaiting_confirmation');
    });
  }

  it('a second refusal stands, without internal tool names in the message', async () => {
    const msg = 'I can\u2019t complete the required save_trip step here.';
    const model = new ScriptedModel([
      tools(geocode),
      tools(route()),
      final({ kind: 'cannot_plan', message: msg, candidate_refs: [] }),
      final({ kind: 'cannot_plan', message: msg, candidate_refs: [] }),
    ]);
    const out = await run(model, 'take me to torbay beach');
    if (out.status !== 'failed') throw new Error(out.status);
    expect(out.message).not.toMatch(/save_trip|place:|route:/);
  });

  it('userFacing keeps ordinary messages', () => {
    expect(userFacing('This is not a driving trip.')).toBe('This is not a driving trip.');
    expect(userFacing('use compute_route')).not.toMatch(/compute_route/);
  });
});

describe('R03: a stop type with no category keeps its meaning', () => {
  it('ice cream is searched as ice cream, not coffee', async () => {
    const maps = new FixtureMaps();
    const ice = call('search_nearby_places', {
      category: 'other',
      keyword: 'ice cream shop',
      along_route: 'route:1',
      near: null,
      max_results: 3,
    });
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
      tools(route()),
      tools(ice),
      tools(
        call(
          'save_trip',
          proposal({
            stops: [{ ref: 'place:2', label: 'icecream', category: 'other', user_minutes: null }],
          }),
        ),
      ),
    ]);
    const out = await run(model, 'take me to Avalon Mall, i want icecream on my way', { maps });
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(
      maps.calls.some(
        (c) =>
          c.method === 'searchText' && (c.input as { query: string }).query === 'ice cream shop',
      ),
    ).toBe(true);
    expect(out.plan.points[1]!.displayName).toBe('Harbour Scoops Ice Cream');
  });

  it('a keyword is only allowed with category "other", and only plain words', async () => {
    const bad = [
      {
        category: 'coffee',
        keyword: 'ice cream',
        along_route: 'route:1',
        near: null,
        max_results: 3,
      },
      { category: 'other', keyword: null, along_route: 'route:1', near: null, max_results: 3 },
      {
        category: 'other',
        keyword: 'x"; DROP TABLE trips;--',
        along_route: 'route:1',
        near: null,
        max_results: 3,
      },
    ];
    for (const args of bad) {
      const c = call('search_nearby_places', args);
      const model = new ScriptedModel([
        tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
        tools(route()),
        tools(c),
        (msgs) => {
          expect(toolResult(msgs, c.id)).toMatchObject({ error: 'invalid_arguments' });
          return final({ kind: 'cannot_plan', message: 'stop', candidate_refs: [] });
        },
        final({ kind: 'cannot_plan', message: 'stop', candidate_refs: [] }),
      ]);
      await run(model, 'take me to Avalon Mall with ice cream');
    }
  });
});

describe('R03 (live finding): an explicit fuel word beats a saved fuel type, enforced by the backend', () => {
  const savedElectric = [
    { key: 'preferred_fuel_type' as const, value: 'electric', source: 'saved' as const },
  ];
  const evSearch = call('search_nearby_places', {
    category: 'ev_charging',
    keyword: null,
    along_route: 'route:1',
    near: null,
    max_results: 3,
  });

  it('“stop for gas” with a saved electric type searches gas stations and proposes a gas stop', async () => {
    const maps = new FixtureMaps();
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
      tools(route()),
      // The recorded live mistake: the model follows the saved type instead of the words.
      tools(evSearch),
      (msgs) => {
        const r = toolResult(msgs, evSearch.id) as { fuel_note: string };
        expect(r.fuel_note).toMatch(/explicitly asked for gas/);
        return tools(
          call(
            'save_trip',
            proposal({
              stops: [
                { ref: 'place:2', label: 'gas', category: 'ev_charging', user_minutes: null },
              ],
            }),
          ),
        );
      },
    ]);
    const out = await run(model, 'Drive me to Avalon Mall and stop for gas on the way.', {
      maps,
      savedPreferences: savedElectric,
    });
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    const queries = maps.calls
      .filter((c) => c.method === 'searchText')
      .map((c) => (c.input as { query: string }).query);
    expect(queries).toContain('gas station');
    expect(queries).not.toContain('EV charging station');
    expect(out.plan.points[1]!.category).toBe('gas_station');
    expect(out.plan.agent.appliedPreferences).toContainEqual(
      expect.objectContaining({
        key: 'preferred_fuel_type',
        source: 'request',
        overrides: 'electric',
      }),
    );
  });

  it('“refuel” names no kind, so the saved electric type still applies', async () => {
    const maps = new FixtureMaps();
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
      tools(route()),
      tools(evSearch),
      tools(
        call(
          'save_trip',
          proposal({
            stops: [
              { ref: 'place:2', label: 'refuel', category: 'ev_charging', user_minutes: null },
            ],
          }),
        ),
      ),
    ]);
    const out = await run(model, 'Drive me to Avalon Mall and stop to refuel on the way.', {
      maps,
      savedPreferences: savedElectric,
    });
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points[1]!.category).toBe('ev_charging');
  });
});

describe('R10 (live finding): “no driving trip” after the destination was found', () => {
  const geocode = call('geocode_place', { query: 'torbay beach', near: 'CURRENT_LOCATION' });

  it('“tget me to the torbay beach”: one refusal gets a second look, and the trip is planned', async () => {
    const model = new ScriptedModel([
      tools(geocode),
      final({
        kind: 'cannot_plan',
        message: 'No driving trip was found in the request.',
        candidate_refs: [],
      }),
      (msgs) => {
        const last = msgs.at(-1)!;
        expect(last.role === 'user' && last.content).toMatch(/This is a driving trip to it/);
        return tools(
          call('save_trip', proposal({ destination: { ref: 'place:1', label: 'torbay beach' } })),
        );
      },
    ]);
    const out = await run(model, 'tget me to the torbay beach');
    expect(out.status).toBe('awaiting_confirmation');
  });

  it('a request by another way of travelling is a real refusal: no second look', async () => {
    const model = new ScriptedModel([
      tools(geocode),
      final({ kind: 'cannot_plan', message: 'This is not a driving trip.', candidate_refs: [] }),
    ]);
    const out = await run(model, 'walk me to the torbay beach');
    expect(out.status).toBe('failed');
    expect(model.seen).toHaveLength(2);
  });
});

describe('live finding: a named place and its own bus stop are one place', () => {
  it('“Avalon Mall” is not asked about; the model sees the mall only', async () => {
    const geocode = call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' });
    const model = new ScriptedModel([
      tools(geocode),
      (msgs) => {
        const r = toolResult(msgs, geocode.id) as { candidates: { name: string }[] };
        expect(r.candidates).toHaveLength(1);
        return tools(
          call('save_trip', proposal({ destination: { ref: 'place:1', label: 'Avalon Mall' } })),
        );
      },
    ]);
    const out = await run(model, 'Drive me to Avalon Mall, and stop for gas and then coffee.');
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points.at(-1)!.placeId).toBe('ChIJfixture_avalon');
  });
});
