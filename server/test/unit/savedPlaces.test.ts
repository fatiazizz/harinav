import { describe, expect, it } from 'vitest';
import { runPlanning } from '../../src/agent/orchestrator.js';
import { findAliases, type AliasPlace } from '../../src/agent/savedPlaceAliases.js';
import { emptyState } from '../../src/agent/tools.js';
import { FixtureMaps } from '../../eval/fixtureMaps.js';
import { ScriptedModel, call, proposal, tools } from '../helpers/scriptedModel.js';

// E03: explicit saved places. Synthetic data only (no real addresses).
const HOME: AliasPlace = { kind: 'home', label: 'Home', placeId: 'ChIJfixture_home00001' };
const WORK: AliasPlace = { kind: 'work', label: 'Work', placeId: 'ChIJfixture_work00001' };
const GYM: AliasPlace = { kind: 'favorite', label: 'Gym', placeId: 'ChIJfixture_gym000001' };
const GYM2: AliasPlace = {
  kind: 'favorite',
  label: 'Gym downtown',
  placeId: 'ChIJfixture_gym000002',
};
const COFFEE: AliasPlace = {
  kind: 'favorite',
  label: 'My favorite coffee shop',
  placeId: 'ChIJfixture_cafe00001',
};

describe('findAliases: explicit references only, by fixed rules', () => {
  const saved = [HOME, WORK, GYM, COFFEE];
  it.each([
    ['Take me home.', ['Home']],
    ['Take me to work.', ['Work']],
    ['Take me home and stop for gas', ['Home']],
    ['Take me from work to home', ['Home', 'Work']],
    ['Take me to my favorite coffee shop', ['My favorite coffee shop']],
    ['I need to be at work by 8 AM', ['Work']],
    ['Take me to the gym and then home', ['Home', 'Gym']],
  ])('%s', (text, labels) => {
    expect(findAliases(text, saved).named.map((p) => p.label)).toEqual(labels);
  });

  it('a business name or a verb is not an alias', () => {
    expect(findAliases('Take me to Home Depot', saved).named).toEqual([]);
    expect(findAliases('I want to work out at a gym near Water St', [HOME, WORK]).named).toEqual(
      [],
    );
  });

  it('Home or Work not configured: reported as missing, nothing guessed', () => {
    expect(findAliases('take me home', [])).toEqual({
      named: [],
      missing: ['home'],
      ambiguous: null,
    });
  });

  it('two favourites the same words could mean: ambiguous', () => {
    const r = findAliases('take me to the gym downtown', [GYM, GYM2]);
    expect(r.ambiguous?.map((p) => p.label)).toEqual(['Gym', 'Gym downtown']);
  });
});

const NOW = new Date('2026-12-20T16:00:00Z');
const GPS = { lat: 47.5734, lng: -52.7329 };
const run = (text: string, model: ScriptedModel, saved: AliasPlace[], maps = new FixtureMaps()) =>
  runPlanning({
    mode: { kind: 'initial', text },
    userText: text,
    timeZone: 'America/St_Johns',
    currentLocation: GPS,
    state: emptyState(),
    model,
    maps,
    now: () => NOW,
    savedPlaces: findAliases(text, saved),
  });

describe('saved places in the AI planner', () => {
  it('"take me home" uses the saved place; the model sees a ref and the label, never an address', async () => {
    const model = new ScriptedModel([
      (msgs) => {
        const context = JSON.stringify(msgs);
        expect(context).toContain('place:1 = <untrusted_saved_label>Home</untrusted_saved_label>');
        expect(context).not.toMatch(/ChIJfixture_home|47\.\d{3}|Rd|St\b/);
        return tools(
          call('save_trip', proposal({ destination: { ref: 'place:1', label: 'home' } })),
        );
      },
    ]);
    const out = await run('Take me home', model, [HOME]);
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points.at(-1)!.placeId).toBe('ChIJfixture_home00001');
  });

  it('Home not saved: the backend asks before any model call', async () => {
    const model = new ScriptedModel([]);
    const out = await run('Take me home', model, []);
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.question).toMatch(/not saved a Home place/);
    expect(model.seen).toHaveLength(0);
  });

  it('ambiguous favourites: the user chooses between them', async () => {
    const out = await run('take me to the gym downtown', new ScriptedModel([]), [GYM, GYM2]);
    if (out.status !== 'awaiting_clarification') throw new Error(out.status);
    expect(out.candidates.map((c) => c.name)).toEqual(['Gym', 'Gym downtown']);
  });

  it('an explicit place in the request is planned when the model uses it instead', async () => {
    const model = new ScriptedModel([
      tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' })),
      tools(call('save_trip', proposal({ destination: { ref: 'place:2', label: 'Avalon Mall' } }))),
    ]);
    // "work" is saved, but this request names a specific destination.
    const out = await run('From work, take me to Avalon Mall', model, [WORK]);
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points.at(-1)!.displayName).toBe('Avalon Mall');
  });

  it('CP8 §4B: “Take me from home to work” uses both saved places; no place ID or address reaches the model', async () => {
    const model = new ScriptedModel([
      (msgs) => {
        const context = JSON.stringify(msgs);
        expect(context).toMatch(/place:\d = <untrusted_saved_label>Home<\/untrusted_saved_label>/);
        expect(context).toMatch(/place:\d = <untrusted_saved_label>Work<\/untrusted_saved_label>/);
        expect(context).not.toMatch(/ChIJfixture_|47\.\d{3}|-52\.\d{3}/);
        return tools(
          call(
            'save_trip',
            proposal({
              origin: { ref: 'place:1', label: 'home' },
              destination: { ref: 'place:2', label: 'work' },
            }),
          ),
        );
      },
    ]);
    const out = await run('Take me from home to work', model, [HOME, WORK]);
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points[0]!.placeId).toBe('ChIJfixture_home00001');
    expect(out.plan.points.at(-1)!.placeId).toBe('ChIJfixture_work00001');
  });

  it('CP8 §4B: a custom favourite named in the request is used (explicit alias)', async () => {
    const model = new ScriptedModel([
      (msgs) => {
        expect(JSON.stringify(msgs)).toContain(
          '<untrusted_saved_label>My favorite coffee shop</untrusted_saved_label>',
        );
        return tools(
          call(
            'save_trip',
            proposal({ destination: { ref: 'place:1', label: 'my favorite coffee shop' } }),
          ),
        );
      },
    ]);
    const out = await run('Take me to my favorite coffee shop', model, [HOME, COFFEE]);
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points.at(-1)!.placeId).toBe('ChIJfixture_cafe00001');
  });

  it('CP8 §4B: a request that names no saved place never uses one (nothing automatic)', async () => {
    const model = new ScriptedModel([
      (msgs) => {
        const context = JSON.stringify(msgs);
        expect(context).not.toMatch(/untrusted_saved_label|Saved places named/);
        return tools(call('geocode_place', { query: 'Signal Hill', near: 'CURRENT_LOCATION' }));
      },
      tools(call('save_trip', proposal({ destination: { ref: 'place:1', label: 'Signal Hill' } }))),
    ]);
    const out = await run('Take me to Signal Hill', model, [HOME, WORK, GYM, COFFEE]);
    if (out.status !== 'awaiting_confirmation') throw new Error(out.status);
    expect(out.plan.points.map((p) => p.placeId)).not.toContain('ChIJfixture_home00001');
  });
});
