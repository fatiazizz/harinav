import { describe, expect, it } from 'vitest';
import { runPlanning, type RunInput } from '../../src/agent/orchestrator.js';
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
 * CP8-UAT-04: a destination is checked for relevance (backend match rules) and for
 * routability (Google's answer), and a failure is recovered from without repeating
 * the same route request or claiming a place was found. Scripted model + fixtures.
 */
const NOW = new Date('2026-12-21T16:00:00Z');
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
const geocode = (query: string) => call('geocode_place', { query, near: 'CURRENT_LOCATION' });
const route = (dest = 'place:1') =>
  call('compute_route', {
    origin: 'CURRENT_LOCATION',
    stops: [],
    destination: dest,
    avoid_tolls: null,
    avoid_highways: null,
  });
const routeCalls = (maps: FixtureMaps) => maps.calls.filter((c) => c.method === 'computeRoute');

describe('CP8-UAT-04: the owner’s sequence, “take me to the zorvex”', () => {
  const TEXT = 'take me to the zorvex';

  it('a single similar-looking result is not confirmed for the user: the model’s question stands', async () => {
    const model = new ScriptedModel([
      tools(geocode('zorvex')),
      final({
        kind: 'clarification',
        message: 'Did you mean Zorvexa Systems?',
        candidate_refs: ['place:1'],
      }),
    ]);
    const out = await run(model, TEXT);
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.candidates.map((c) => c.name)).toEqual(['Zorvexa Systems']);
    // No "only one match, using it" auto-continue.
    expect(model.turnsUsed).toBe(2);
  });

  it('a plan to a merely similar, far-away name is confirmed with the user before any route', async () => {
    const maps = new FixtureMaps();
    const model = new ScriptedModel([
      tools(geocode('zorvex')),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'zorvex' } }))),
    ]);
    const out = await run(model, TEXT, { maps });
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.question).toMatch(/closest name I found for “zorvex” is Zorvexa Systems/);
    expect(out.question).toMatch(/far from your location/);
    expect(routeCalls(maps)).toHaveLength(0);
  });

  it('a route failure asks for another place, is never repeated, and nothing claims the place was found', async () => {
    const maps = new FixtureMaps();
    const state = emptyState();
    const model = new ScriptedModel([tools(geocode('zorvex')), tools(route())]);
    const out = await run(model, TEXT, { maps, state });
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.question).toMatch(/no driving route to it could be found/);
    expect(out.question).not.toMatch(/corrected|found: continuing/);
    expect(state.unroutable).toEqual(['place:1']);
    expect(routeCalls(maps)).toHaveLength(1);
    expect(state.steps.map((s) => s.summary).join(' ')).not.toMatch(/corrected automatically/);

    // The user types another place; the model tries the same route again and then a
    // plan with it: neither reaches Google, and the plan is refused.
    const model2 = new ScriptedModel([
      tools(route()),
      (msgs) => {
        const last = msgs.filter((m) => m.role === 'tool').at(-1);
        expect(last && last.role === 'tool' && last.content).toMatch(/no_route/);
        return tools(
          call('save_trip', proposal({ destination: { ref: 'place:1', label: 'zorvex' } })),
        );
      },
    ]);
    const out2 = await runPlanning({
      mode: { kind: 'clarify', question: out.question, answer: 'Signal Hill' },
      userText: TEXT,
      timeZone: 'America/St_Johns',
      currentLocation: GPS,
      state,
      model: model2,
      maps,
      now: () => NOW,
    });
    expect(out2.status).toBe('awaiting_clarification');
    expect(routeCalls(maps)).toHaveLength(1);
  });

  it('after the failure the user’s corrected destination is planned in the same workflow', async () => {
    const maps = new FixtureMaps();
    const state = emptyState();
    await run(new ScriptedModel([tools(geocode('zorvex')), tools(route())]), TEXT, {
      maps,
      state,
    });
    const model2 = new ScriptedModel([
      tools(geocode('Signal Hill')),
      tools(route('place:2')),
      tools(call('save_trip', proposal({ destination: { ref: 'place:2', label: 'Signal Hill' } }))),
    ]);
    const out = await runPlanning({
      mode: { kind: 'clarify', question: 'q', answer: 'Signal Hill' },
      // As the service builds it: the request plus the user's answers.
      userText: `${TEXT}\nSignal Hill`,
      timeZone: 'America/St_Johns',
      currentLocation: GPS,
      state,
      model: model2,
      maps,
      now: () => NOW,
    });
    expect(out.status).toBe('awaiting_confirmation');
  });
});

describe('CP8-UAT-04: deterministic destination validation', () => {
  it('a single unrelated result: the model is told, and it is never offered as a suggestion', async () => {
    const maps = new FixtureMaps();
    // The R11 fixture: "zorvex" words return Torbay Road Mall. Here the words share
    // nothing with it (no kind word either), so it is not even a suggestion.
    const model = new ScriptedModel([
      tools(geocode('Zorvex Tower')),
      tools(
        call('save_trip', proposal({ destination: { ref: 'place:1', label: 'Zorvex Tower' } })),
      ),
    ]);
    const out = await run(model, 'take me to Zorvex Tower', { maps });
    expect(out).toMatchObject({ status: 'failed', code: 'no_match' });
    if (out.status === 'failed') expect(out.message).toMatch(/couldn't find “Zorvex Tower”/);
    expect(routeCalls(maps)).toHaveLength(0);
  });

  it('a single exact but unroutable result (an island): asks for another place, one route call only', async () => {
    const maps = new FixtureMaps();
    const model = new ScriptedModel([tools(geocode('Gull Island Lighthouse')), tools(route())]);
    const out = await run(model, 'take me to Gull Island Lighthouse', { maps });
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.question).toMatch(/I found Gull Island Lighthouse .*no driving route/);
    expect(routeCalls(maps)).toHaveLength(1);
  });

  it('an unroutable destination found only at the final plan is handled the same way', async () => {
    const maps = new FixtureMaps();
    const model = new ScriptedModel([
      tools(geocode('Gull Island Lighthouse')),
      tools(
        call(
          'save_trip',
          proposal({ destination: { ref: 'place:1', label: 'Gull Island Lighthouse' } }),
        ),
      ),
    ]);
    const out = await run(model, 'take me to Gull Island Lighthouse', { maps });
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.question).toMatch(/no driving route/);
  });

  it('no results: a clear “not found”, nothing invented', async () => {
    const model = new ScriptedModel([
      tools(geocode('Blorptown Arena')),
      final({
        kind: 'cannot_plan',
        message: 'I couldn\u2019t find Blorptown Arena.',
        candidate_refs: [],
      }),
    ]);
    const out = await run(model, 'take me to Blorptown Arena');
    expect(out).toMatchObject({ status: 'failed', code: 'cannot_plan' });
  });

  it('several weak results that share nothing with the words: “not found”, no suggestions', async () => {
    const model = new ScriptedModel([
      tools(geocode('qwerty')),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'qwerty' } }))),
    ]);
    const out = await run(model, 'take me to qwerty');
    expect(out).toMatchObject({ status: 'failed', code: 'no_match' });
  });

  it('several genuinely matching places (“the mall”): the user is asked which', async () => {
    const model = new ScriptedModel([
      tools(geocode('mall')),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'the mall' } }))),
    ]);
    const out = await run(model, 'take me to the mall');
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.candidates.length).toBeGreaterThan(1);
  });

  it('a nearby destination with a typo is planned (typo tolerance kept)', async () => {
    const model = new ScriptedModel([
      tools(geocode('Avlon Mall')),
      tools(route()),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'Avlon Mall' } }))),
    ]);
    const out = await run(model, 'take me to Avlon Mall');
    expect(out.status).toBe('awaiting_confirmation');
  });

  it('a strong, unique, exact match: the model asking to confirm it is still corrected once', async () => {
    const model = new ScriptedModel([
      tools(geocode('Signal Hill')),
      final({
        kind: 'clarification',
        message: 'Do you mean Signal Hill National Historic Site?',
        candidate_refs: ['place:1'],
      }),
      tools(route()),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'Signal Hill' } }))),
    ]);
    const out = await run(model, 'take me to Signal Hill');
    expect(out.status).toBe('awaiting_confirmation');
  });
});

describe('CP8-UAT-01: a request that is only a place name is the destination', () => {
  it('the request shape is decided by fixed rules', async () => {
    const { placeOnlyRequest } = await import('../../src/agent/requestShape.js');
    for (const t of ['avalon mall', 'Signal Hill', 'home', 'the mall', 'Tim Hortons Kenmount Rd'])
      expect(placeOnlyRequest(t), t).toBe(true);
    for (const t of [
      'from avalon mall',
      'take me to avalon mall',
      'avalon mall to signal hill',
      'starting at avalon mall',
      'avalon mall and stop for gas',
      'avalon mall?',
      'I need to be at avalon mall by 5 pm',
    ])
      expect(placeOnlyRequest(t), t).toBe(false);
  });

  it('the model is told the place is the destination, starting from the current location', async () => {
    const model = new ScriptedModel([
      final({ kind: 'cannot_plan', message: 'x', candidate_refs: [] }),
    ]);
    await run(model, 'avalon mall');
    const block = model.seen[0]!.find((m) => m.role === 'user')!.content as string;
    expect(block).toMatch(/only a place name\. It is the DESTINATION/);
    expect(block).toMatch(/starts at CURRENT_LOCATION/);
  });

  it('“where do you want to go from Avalon Mall?” is corrected once, and the trip goes to Avalon Mall', async () => {
    const model = new ScriptedModel([
      tools(geocode('avalon mall')),
      final({
        kind: 'clarification',
        message: 'Where would you like to go from Avalon Mall?',
        candidate_refs: ['place:1'],
      }),
      tools(route()),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'avalon mall' } }))),
    ]);
    const out = await run(model, 'avalon mall');
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points[0]!.label).toMatch(/current location/i);
    expect(out.plan.points.at(-1)!.label).toBe('avalon mall');
  });

  it('a plan using the place as the start is refused, then proposed correctly', async () => {
    const model = new ScriptedModel([
      tools(geocode('avalon mall')),
      tools(
        call(
          'save_trip',
          proposal({
            origin: { ref: 'place:1', label: 'avalon mall' },
            destination: { ref: 'place:1', label: 'avalon mall' },
          }),
        ),
      ),
      (msgs) => {
        expect(JSON.stringify(msgs.at(-1))).toMatch(/place_is_destination/);
        return tools(
          call('save_trip', proposal({ destination: { ref: 'place:1', label: 'avalon mall' } })),
        );
      },
    ]);
    const out = await run(model, 'avalon mall');
    expect(out.status).toBe('awaiting_confirmation');
  });

  it('without a current location the question for a starting point stands', async () => {
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'avalon mall', near: null })),
      final({
        kind: 'clarification',
        message: 'Where are you starting from?',
        candidate_refs: [],
      }),
    ]);
    const out = await run(model, 'avalon mall', { currentLocation: null });
    expect(out.status).toBe('awaiting_clarification');
    const block = model.seen[0]!.find((m) => m.role === 'user')!.content as string;
    expect(block).toMatch(/Ask for the starting point/);
  });

  it('an explicit start is still a start (“from Avalon Mall to Signal Hill”)', async () => {
    const model = new ScriptedModel([
      tools(geocode('Avalon Mall'), geocode('Signal Hill')),
      tools(
        call(
          'save_trip',
          proposal({
            origin: { ref: 'place:1', label: 'Avalon Mall' },
            destination: { ref: 'place:2', label: 'Signal Hill' },
          }),
        ),
      ),
    ]);
    const out = await run(model, 'from Avalon Mall to Signal Hill');
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points[0]!.label).toBe('Avalon Mall');
  });

  it('an ambiguous place name alone is still a question (“the mall”)', async () => {
    const model = new ScriptedModel([
      tools(geocode('mall')),
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'the mall' } }))),
    ]);
    const out = await run(model, 'the mall');
    expect(out.status).toBe('awaiting_clarification');
  });

  it('a saved place named alone (“home”) is that saved place', async () => {
    const { findAliases } = await import('../../src/agent/savedPlaceAliases.js');
    const home = { kind: 'home' as const, label: 'Home', placeId: 'ChIJhome' };
    expect(findAliases('home', [home]).named).toEqual([home]);
    expect(findAliases('My home.', [home]).named).toEqual([home]);
    expect(findAliases('work', []).missing).toEqual(['work']);
    expect(findAliases('Home Depot', [home]).named).toEqual([]);
  });
});

describe('CP8-UAT-03: a large detour from stops is explained, never hidden or changed', () => {
  it('the plan says how much driving the stops add, using Google’s times as they are', async () => {
    const model = new ScriptedModel([
      tools(geocode('Avalon Mall')),
      tools(route()),
      tools(
        call('search_nearby_places', {
          category: 'gas_station',
          keyword: null,
          near: null,
          along_route: 'route:1',
          max_results: 3,
        }),
        call('search_nearby_places', {
          category: 'coffee',
          keyword: null,
          near: null,
          along_route: 'route:1',
          max_results: 3,
        }),
      ),
      (msgs) => {
        const refs = msgs
          .filter((m) => m.role === 'tool')
          .flatMap((m) =>
            m.role === 'tool' ? [...m.content.matchAll(/place:\d+/g)].map((x) => x[0]) : [],
          );
        const [gas, coffee] = [refs.find((r) => r !== 'place:1')!, refs.at(-1)!];
        return tools(
          call(
            'save_trip',
            proposal({
              stops: [
                { ref: gas, label: 'gas', category: 'gas_station', user_minutes: null },
                { ref: coffee, label: 'coffee', category: 'coffee', user_minutes: null },
              ],
            }),
          ),
        );
      },
    ]);
    const out = await run(model, 'take me to Avalon Mall, stop for gas and coffee');
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    // Fixture: 6 min per leg; direct 6 min, with two stops 18 min of driving.
    expect(out.plan.totals.drivingSeconds).toBe(18 * 60);
    expect(out.plan.agent.notes.join(' ')).toMatch(
      /stops add about 12 min of driving compared with going straight there \(6 min\)/,
    );
  });
});

describe('a request with no destination is asked about, not refused as "not found"', () => {
  it('searching only for kinds of places, then giving up, becomes “Where are you going?”', async () => {
    const model = new ScriptedModel([
      tools(geocode('gas, a pharmacy and coffee')),
      final({
        kind: 'cannot_plan',
        message: 'I couldn\u2019t find an exact match for "gas, a pharmacy and coffee".',
        candidate_refs: [],
      }),
    ]);
    const out = await run(
      model,
      'Make three stops: gas, a pharmacy and coffee, and get there within 20 minutes.',
    );
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.question).toBe('Where are you going? I need a destination to plan the route.');
  });

  it('an unknown specific name is still a clear “not found”', async () => {
    const model = new ScriptedModel([
      tools(geocode('Blorptown Arena')),
      final({
        kind: 'cannot_plan',
        message: 'I couldn\u2019t find Blorptown Arena.',
        candidate_refs: [],
      }),
    ]);
    const out = await run(model, 'take me to Blorptown Arena');
    expect(out).toMatchObject({ status: 'failed', code: 'cannot_plan' });
  });
});
