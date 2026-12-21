import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setFaultFixture, setModelAdapter } from '../../src/agent/index.js';
import { createApp } from '../../src/app.js';
import { env } from '../../src/config/env.js';
import { pool } from '../../src/db/pool.js';
import { setMapsProvider } from '../../src/integrations/maps/index.js';
import { ProviderError } from '../../src/integrations/maps/providerErrors.js';
import { settled } from '../../src/modules/workflows/agentPlanningService.js';
import { SESSION_COOKIE } from '../../src/modules/sessions/sessionPolicy.js';
import { FixtureMaps } from '../../eval/fixtureMaps.js';
import { clearAllTables } from '../helpers/db.js';
import {
  ScriptedModel,
  call,
  final,
  proposal,
  tools,
  type ScriptStep,
} from '../helpers/scriptedModel.js';

// Integration tests of AI planning over HTTP with a SCRIPTED model and FIXTURE
// maps: they prove our API, workflow storage, recovery, confirmation and
// ownership rules. They do not prove the live OpenAI or Google integration.

const ORIGIN = env.APP_ORIGIN;
const GPS = { lat: 47.5734, lng: -52.7329 };
const TZ = 'America/St_Johns';
const MULTI = 'Drive me to Avalon Mall, and stop for gas and then coffee on the way.';
let maps: FixtureMaps;
const app = createApp({ rateLimits: { aiPlanPerIpHour: 1000, aiPlanPerGuestDay: 1000 } });

beforeEach(async () => {
  await clearAllTables();
  maps = new FixtureMaps();
  setMapsProvider(maps);
  setFaultFixture(null);
});
afterEach(() => setModelAdapter(null));
afterAll(async () => {
  setMapsProvider(null);
  setFaultFixture(undefined);
  await pool.end();
});

async function guestCookie(): Promise<string> {
  const res = await request(app).get('/api/session');
  const raw = res.headers['set-cookie'] as unknown as string[];
  return raw.find((c) => c.startsWith(`${SESSION_COOKIE}=`))!.split(';')[0]!;
}

const post = (cookie: string, path: string, body: object, a = app) =>
  request(a).post(path).set('Cookie', cookie).set('Origin', ORIGIN).send(body);
const getWf = (cookie: string, id: string) =>
  request(app).get(`/api/workflows/${id}`).set('Cookie', cookie);

function useModel(script: ScriptStep[]): ScriptedModel {
  const m = new ScriptedModel(script);
  setModelAdapter(m);
  return m;
}

async function plan(cookie: string, text = MULTI, extra: object = {}) {
  const res = await post(cookie, '/api/trips/plan', {
    text,
    timeZone: TZ,
    location: GPS,
    ...extra,
  });
  expect(res.status).toBe(202);
  await settled(res.body.workflowId);
  return res.body.workflowId as string;
}

const geocodeAvalon = () =>
  call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' });
const routeToAvalon = () =>
  call('compute_route', {
    origin: 'CURRENT_LOCATION',
    stops: [],
    destination: 'place:1',
    avoid_tolls: null,
    avoid_highways: null,
  });
const search = (category: string) =>
  call('search_nearby_places', { category, along_route: 'route:1', near: null, max_results: 3 });
const saveMulti = (over: Record<string, unknown> = {}) =>
  call(
    'save_trip',
    proposal({
      stops: [
        { ref: 'place:2', label: 'gas', category: 'gas_station', user_minutes: null },
        { ref: 'place:4', label: 'coffee', category: 'coffee', user_minutes: null },
      ],
      ...over,
    }),
  );
const happy = (over: Record<string, unknown> = {}): ScriptStep[] => [
  tools(geocodeAvalon()),
  tools(routeToAvalon()),
  tools(search('gas_station'), search('coffee')),
  tools(saveMulti(over)),
];

describe('POST /api/trips/plan → GET /api/workflows/:id → POST /api/trips', () => {
  it('plans in the background, shows the steps, and saves only on confirmation', async () => {
    const cookie = await guestCookie();
    useModel(happy());
    const id = await plan(cookie);

    const res = await getWf(cookie, id);
    expect(res.status).toBe(200);
    const wf = res.body.workflow;
    expect(wf.status).toBe('awaiting_confirmation');
    expect(wf.request).toBe(MULTI);
    expect(wf.steps.map((s: { tool: string }) => s.tool)).toEqual([
      'geocode_place',
      'compute_route',
      'search_nearby_places',
      'search_nearby_places',
      'save_trip',
    ]);
    expect(wf.plan.points.map((p: { label: string }) => p.label)).toEqual([
      'Current location',
      'gas',
      'coffee',
      'Avalon Mall',
    ]);
    expect(wf.timing.turns).toBe(4);

    // Nothing is saved before the user confirms (FR-23).
    const before = await pool.query('SELECT count(*)::int AS n FROM trips');
    expect(before.rows[0].n).toBe(0);
    const confirm = await post(cookie, '/api/trips', { workflowId: id });
    expect(confirm.status).toBe(201);
    expect(confirm.body.trip.stops.map((s: { label: string }) => s.label)).toEqual([
      'Current location',
      'gas',
      'coffee',
      'Avalon Mall',
    ]);
    const again = await post(cookie, '/api/trips', { workflowId: id });
    expect(again.status).toBe(200);
    expect(again.body.trip.id).toBe(confirm.body.trip.id);
    expect((await getWf(cookie, id)).body.workflow.status).toBe('completed');
  });

  it('keeps GPS out of the agent state and the model conversation', async () => {
    const cookie = await guestCookie();
    const model = useModel(happy());
    const id = await plan(cookie);
    const { rows } = await pool.query('SELECT execution_data FROM workflow_states WHERE id = $1', [
      id,
    ]);
    const stored = JSON.stringify(rows[0].execution_data);
    expect(stored).not.toContain(String(GPS.lat));
    expect(stored).not.toContain(String(GPS.lng));
    expect(JSON.stringify(model.seen)).not.toMatch(/47\.\d{3}|52\.\d{3}/);
  });

  it('records evaluation events without user text or IDs', async () => {
    const cookie = await guestCookie();
    useModel(happy());
    const id = await plan(cookie);
    const { rows } = await pool.query(
      `SELECT event_type, tool_name, success, prompt_version, model FROM evaluation_events
        WHERE workflow_id = $1 ORDER BY created_at`,
      [id],
    );
    const count = (t: string) => rows.filter((r) => r.event_type === t).length;
    expect(count('llm_call')).toBe(4);
    expect(count('tool_call')).toBe(4);
    expect(count('workflow_outcome')).toBe(1);
    expect(rows.every((r) => r.prompt_version === 'trip-planner@6')).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/Avalon|gas station|coffee shop/);
  });

  it('validates the request', async () => {
    const cookie = await guestCookie();
    useModel([]);
    const bad = [
      { text: 'hi', timeZone: TZ, location: null },
      { text: MULTI, timeZone: 'Mars/Olympus', location: null },
      { text: MULTI, timeZone: TZ, location: { lat: 200, lng: 0 } },
      { text: 'x'.repeat(1001), timeZone: TZ, location: null },
      { text: MULTI, timeZone: TZ, location: null, model: 'gpt-5.5' },
    ];
    for (const body of bad) {
      const res = await post(cookie, '/api/trips/plan', body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    const noOrigin = await request(app)
      .post('/api/trips/plan')
      .set('Cookie', cookie)
      .send({ text: MULTI, timeZone: TZ, location: null });
    expect(noOrigin.status).toBe(403);
  });
});

describe('clarification (FR-07)', () => {
  it('asks with verified candidates and continues with the user’s choice', async () => {
    const cookie = await guestCookie();
    useModel([
      tools(call('geocode_place', { query: 'the mall', near: 'CURRENT_LOCATION' })),
      final({
        kind: 'clarification',
        message: 'Which mall do you mean?',
        candidate_refs: ['place:1', 'place:2', 'place:3'],
      }),
    ]);
    const id = await plan(cookie, 'Take me to the mall');
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.status).toBe('awaiting_clarification');
    expect(wf.clarification.question).toBe('Which mall do you mean?');
    expect(wf.clarification.candidates).toHaveLength(3);
    expect(wf.clarification.candidates[0]).toMatchObject({
      ref: 'place:1',
      name: expect.any(String),
    });
    expect(wf.canClarify).toBe(true);

    const bad = await post(cookie, `/api/workflows/${id}/clarify`, { candidateRef: 'place:9' });
    expect(bad.status).toBe(422);

    const model2 = useModel([
      (msgs) => {
        const last = msgs.at(-1)!;
        expect(last.role === 'user' && last.content).toContain('I choose place:2.');
        return tools(
          call('save_trip', proposal({ destination: { ref: 'place:2', label: 'the mall' } })),
        );
      },
    ]);
    const res = await post(cookie, `/api/workflows/${id}/clarify`, {
      candidateRef: 'place:2',
      location: GPS,
    });
    expect(res.status).toBe(202);
    await settled(id);
    expect(model2.turnsUsed).toBe(1);
    const done = (await getWf(cookie, id)).body.workflow;
    expect(done.status).toBe('awaiting_confirmation');
    expect(done.plan.points.at(-1).label).toBe('the mall');
    const { rows } = await pool.query('SELECT clarifications FROM workflow_states WHERE id = $1', [
      id,
    ]);
    // A tapped choice is stored as a reference, never as Google's text.
    expect(rows[0].clarifications).toEqual([
      { question: 'Which mall do you mean?', answer: '', candidateRef: 'place:2' },
    ]);
  });

  it('refuses an answer when no question is open', async () => {
    const cookie = await guestCookie();
    useModel(happy());
    const id = await plan(cookie);
    const res = await post(cookie, `/api/workflows/${id}/clarify`, { answer: 'yes' });
    expect(res.status).toBe(409);
  });
});

describe('recovery (FR-24, FR-34, DEC-21)', () => {
  it('a failed route keeps the geocoding; retry resumes with the route only', async () => {
    setFaultFixture({ tool: 'compute_route', mode: 'once' });
    const cookie = await guestCookie();
    useModel([tools(geocodeAvalon()), tools(routeToAvalon())]);
    const id = await plan(cookie);

    const failed = (await getWf(cookie, id)).body.workflow;
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatchObject({ code: 'provider_unavailable', retryable: true });
    expect(failed.canRetry).toBe(true);
    expect(failed.steps.map((s: { status: string }) => s.status)).toEqual(['completed', 'failed']);
    // The manual planner gets the destination the AI already verified.
    expect(failed.fallback.destination).toMatchObject({
      placeId: 'ChIJfixture_avalon',
      label: 'Avalon Mall',
      displayName: 'Avalon Mall',
    });

    const model2 = useModel([tools(search('gas_station'), search('coffee')), tools(saveMulti())]);
    const res = await post(cookie, `/api/workflows/${id}/retry`, { location: GPS });
    expect(res.status).toBe(202);
    await settled(id);
    const done = (await getWf(cookie, id)).body.workflow;
    expect(done.status).toBe('awaiting_confirmation');
    expect(model2.turnsUsed).toBe(2);
    const geocodes = maps.calls.filter(
      (c) => c.method === 'searchText' && (c.input as { query: string }).query === 'Avalon Mall',
    );
    expect(geocodes).toHaveLength(1);
    expect(
      done.steps
        .filter((s: { tool: string }) => s.tool === 'compute_route')
        .map((s: { status: string }) => s.status),
    ).toEqual(['failed', 'completed']);
  });

  it('retries are limited and only allowed for retryable failures', async () => {
    setFaultFixture({ tool: 'compute_route', mode: 'always' });
    const cookie = await guestCookie();
    useModel([tools(geocodeAvalon()), tools(routeToAvalon())]);
    const id = await plan(cookie);
    for (let i = 0; i < 2; i++) {
      useModel([]);
      expect((await post(cookie, `/api/workflows/${id}/retry`, {})).status).toBe(202);
      await settled(id);
    }
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.canRetry).toBe(false);
    expect((await post(cookie, `/api/workflows/${id}/retry`, {})).status).toBe(409);

    useModel([final({ kind: 'cannot_plan', message: 'Not a drive.', candidate_refs: [] })]);
    const id2 = await plan(cookie, 'Write me a poem');
    const wf2 = (await getWf(cookie, id2)).body.workflow;
    expect(wf2.error).toMatchObject({ code: 'cannot_plan', retryable: false });
    expect((await post(cookie, `/api/workflows/${id2}/retry`, {})).status).toBe(409);
  });

  it('a run cut off by a restart is reported as interrupted and can be retried', async () => {
    const cookie = await guestCookie();
    const session = await pool.query('SELECT id FROM sessions LIMIT 1');
    const { rows } = await pool.query(
      `INSERT INTO workflow_states (session_id, workflow_type, status, input_text, execution_data)
       VALUES ($1, 'trip_planning', 'processing', 'x', $2) RETURNING id`,
      [
        session.rows[0].id,
        JSON.stringify({
          steps: [],
          agent: { places: [], routes: [], cache: {}, steps: [], turns: 0, aiMs: 0 },
          timeZone: TZ,
          retries: 0,
          faultsUsed: [],
          clarification: null,
          error: null,
        }),
      ],
    );
    const wf = (await getWf(cookie, rows[0].id)).body.workflow;
    expect(wf.status).toBe('failed');
    expect(wf.error.code).toBe('interrupted');
    expect(wf.canRetry).toBe(true);
  });
});

describe('deadline conflicts (FR-22)', () => {
  const tight = { deadline: { kind: 'relative', minutes: 30, time: null, day: null } };

  it('cannot be confirmed until the user picks an option', async () => {
    const cookie = await guestCookie();
    useModel(happy(tight));
    const id = await plan(cookie, `${MULTI} I need to be there in 30 minutes.`);
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.plan.agent.feasibility.status).toBe('infeasible');
    expect(wf.plan.agent.feasibility.shortByMinutes).toBe(8);

    const blocked = await post(cookie, '/api/trips', { workflowId: id });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('deadline_conflict');

    const routesBefore = maps.calls.filter((c) => c.method === 'computeRoute').length;
    const adj = await post(cookie, `/api/workflows/${id}/adjust`, {
      action: 'skip_stop',
      stopIndex: 0,
    });
    expect(adj.status).toBe(200);
    expect(adj.body.plan.points.map((p: { label: string }) => p.label)).toEqual([
      'Current location',
      'coffee',
      'Avalon Mall',
    ]);
    expect(adj.body.plan.agent.feasibility.status).toBe('feasible');
    // Deterministic: one route recomputation, no model call.
    expect(maps.calls.filter((c) => c.method === 'computeRoute').length).toBe(routesBefore + 1);

    expect((await post(cookie, '/api/trips', { workflowId: id })).status).toBe(201);
  });

  it.each([
    [{ action: 'shorten_stops' }, 'feasible'],
    [{ action: 'later_deadline' }, 'feasible'],
    [{ action: 'remove_deadline' }, 'no_deadline'],
  ])('adjust %o → %s', async (body, expected) => {
    const cookie = await guestCookie();
    useModel(happy(tight));
    const id = await plan(cookie, `${MULTI} I need to be there in 30 minutes.`);
    const res = await post(cookie, `/api/workflows/${id}/adjust`, body);
    expect(res.status).toBe(200);
    expect(res.body.plan.agent.feasibility.status).toBe(expected);
  });

  it('rejects bad adjustments', async () => {
    const cookie = await guestCookie();
    useModel(happy());
    const id = await plan(cookie);
    expect(
      (await post(cookie, `/api/workflows/${id}/adjust`, { action: 'skip_stop', stopIndex: 4 }))
        .status,
    ).toBe(422);
    expect(
      (await post(cookie, `/api/workflows/${id}/adjust`, { action: 'later_deadline' })).status,
    ).toBe(422);
    expect((await post(cookie, `/api/workflows/${id}/adjust`, { action: 'reorder' })).status).toBe(
      400,
    );
  });
});

describe('ownership, concurrency and limits (FR-33, AR-16)', () => {
  it('another session cannot see or change a workflow', async () => {
    const owner = await guestCookie();
    const other = await guestCookie();
    useModel(happy());
    const id = await plan(owner);
    expect((await getWf(other, id)).status).toBe(404);
    expect((await post(other, `/api/workflows/${id}/retry`, {})).status).toBe(404);
    expect((await post(other, `/api/workflows/${id}/clarify`, { answer: 'x' })).status).toBe(404);
    expect(
      (await post(other, `/api/workflows/${id}/adjust`, { action: 'remove_deadline' })).status,
    ).toBe(404);
    expect((await post(other, '/api/trips', { workflowId: id })).status).toBe(404);
    expect((await getWf(owner, 'not-a-uuid')).status).toBe(404);
  });

  it('one run at a time per session', async () => {
    const cookie = await guestCookie();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    useModel([
      async () => {
        await gate;
        return final({ kind: 'cannot_plan', message: 'No.', candidate_refs: [] });
      },
    ]);
    const first = await post(cookie, '/api/trips/plan', {
      text: MULTI,
      timeZone: TZ,
      location: null,
    });
    expect(first.status).toBe(202);
    const second = await post(cookie, '/api/trips/plan', {
      text: MULTI,
      timeZone: TZ,
      location: null,
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('planning_in_progress');
    expect((await getWf(cookie, first.body.workflowId)).body.workflow.status).toBe('processing');
    release();
    await settled(first.body.workflowId);
  });

  it('limits AI planning runs per guest per day', async () => {
    const limited = createApp({ rateLimits: { aiPlanPerGuestDay: 2 } });
    const res0 = await request(limited).get('/api/session');
    const cookie = (res0.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const body = { text: MULTI, timeZone: TZ, location: null };
    for (let i = 0; i < 2; i++) {
      useModel([final({ kind: 'cannot_plan', message: 'No.', candidate_refs: [] })]);
      const r = await post(cookie, '/api/trips/plan', body, limited);
      expect(r.status).toBe(202);
      await settled(r.body.workflowId);
    }
    const third = await post(cookie, '/api/trips/plan', body, limited);
    expect(third.status).toBe(429);
    expect(third.body.error.limit).toBe('ai_plan_daily');
    // CP8-UAT-07: which allowance, and when it is back (no infrastructure details).
    expect(third.body.error.message).toMatch(/today's AI planning requests.*try again in about/);
    expect(third.body.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(Date.parse(third.body.error.resetAt)).toBeGreaterThan(Date.now());
  });

  it('CP8-UAT-07: an AI limit does not block account or manual-planning requests', async () => {
    const limited = createApp({ rateLimits: { aiPlanPerIpHour: 1 } });
    const res0 = await request(limited).get('/api/session');
    const cookie = (res0.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    useModel([final({ kind: 'cannot_plan', message: 'No.', candidate_refs: [] })]);
    const ok = await post(
      cookie,
      '/api/trips/plan',
      { text: MULTI, timeZone: TZ, location: null },
      limited,
    );
    await settled(ok.body.workflowId);
    const blocked = await post(
      cookie,
      '/api/trips/plan',
      { text: MULTI, timeZone: TZ, location: null },
      limited,
    );
    expect(blocked.body.error.limit).toBe('ai_plan_ip');
    expect(blocked.body.error.message).toMatch(/this hour's AI planning requests/);
    expect((await request(limited).get('/api/session').set('Cookie', cookie)).status).toBe(200);
    expect((await request(limited).get('/api/trips').set('Cookie', cookie)).status).toBe(200);
  });

  it('development has higher request limits than production; sign-in limits are the same', async () => {
    const { defaultRateLimits, DEFAULT_RATE_LIMITS } =
      await import('../../src/middleware/rateLimits.js');
    const dev = defaultRateLimits('development');
    expect(defaultRateLimits('production')).toEqual(DEFAULT_RATE_LIMITS);
    expect(defaultRateLimits('test')).toEqual(DEFAULT_RATE_LIMITS);
    expect(dev.aiPlanPerIpHour).toBeGreaterThan(DEFAULT_RATE_LIMITS.aiPlanPerIpHour);
    expect(dev.loginPerIpHour).toBe(DEFAULT_RATE_LIMITS.loginPerIpHour);
    const { CAP_DEFAULTS } = await import('../../src/config/env.js');
    expect(CAP_DEFAULTS.development).toMatchObject({
      MAPS_DAILY_CAP_TEXT_SEARCH: 1000,
      MAPS_DAILY_CAP_AUTOCOMPLETE: 2000,
      MAPS_DAILY_CAP_PLACE_DETAILS: 1000,
      MAPS_DAILY_CAP_ROUTES: 1000,
    });
    expect(CAP_DEFAULTS.production.MAPS_DAILY_CAP_TEXT_SEARCH).toBe(60);
  });
});

describe('daily usage limits (cost controls)', () => {
  it('explains which limit was reached, when it resets, and offers manual planning only if it can work', async () => {
    const cookie = await guestCookie();
    maps.searchText = async () => {
      throw new ProviderError('google_maps', 'quota', 'DAILY_CAP_places_text_search');
    };
    useModel([tools(geocodeAvalon())]);
    const id = await plan(cookie);
    let wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.error).toMatchObject({
      code: 'daily_limit',
      retryable: false,
      limit: { service: 'google_maps', sku: 'places_text_search' },
    });
    expect(wf.error.message).toMatch(/today's limit for place searches/);
    expect(wf.error.message).toMatch(/resets at 8:30 PM your time/);
    expect(wf.error.message).toMatch(/plan this trip yourself/);
    expect(wf.canRetry).toBe(false);
    expect(wf.manualAvailable).toBe(true);
    expect(wf.steps[0].summary).toBe("Stopped: today's limit reached");

    // If route calculations are also at their cap, manual planning is not suggested.
    await pool.query(
      `INSERT INTO provider_usage_daily (sku, usage_day, call_count)
       VALUES ('routes_compute', (now() AT TIME ZONE 'utc')::date, $1)`,
      [env.MAPS_DAILY_CAP_ROUTES],
    );
    wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.manualAvailable).toBe(false);
    expect(wf.error.message).not.toMatch(/plan this trip yourself/);
    expect(wf.error.message).toMatch(/try again after the reset/);
  });
});

describe('hand-over to the manual planner (CP4-02, DEC-21)', () => {
  it('a finished proposal hands over start, stops in order with their minutes, and route options', async () => {
    const cookie = await guestCookie();
    useModel(
      happy({
        avoid_tolls: true,
        stops: [
          { ref: 'place:2', label: 'gas', category: 'gas_station', user_minutes: 20 },
          { ref: 'place:4', label: 'coffee', category: 'coffee', user_minutes: null },
        ],
      }),
    );
    const id = await plan(cookie);
    const callsBefore = maps.calls.length;
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.status).toBe('awaiting_confirmation');
    expect(wf.fallback).toEqual({
      origin: { kind: 'current' },
      destination: {
        placeId: 'ChIJfixture_avalon',
        label: 'Avalon Mall',
        labelSource: 'words',
        displayName: 'Avalon Mall',
        secondaryText: expect.any(String),
      },
      stops: [
        expect.objectContaining({ label: 'gas', category: 'gas_station', minutes: 20 }),
        // The planned (estimated) minutes travel too, so the manual plan matches.
        expect.objectContaining({ label: 'coffee', category: 'coffee', minutes: 10 }),
      ],
      avoidTolls: true,
      avoidHighways: false,
      deadline: null,
    });
    // No coordinates in the hand-over, and reading it costs no map calls.
    expect(JSON.stringify(wf.fallback)).not.toMatch(/47\.\d|52\.\d/);
    await getWf(cookie, id);
    expect(maps.calls.length).toBe(callsBefore);
  });

  it('hands the deadline over with the plan, same meaning in both planners (R02)', async () => {
    const cookie = await guestCookie();
    useModel(happy({ deadline: { kind: 'relative', minutes: 30, time: null, day: null } }));
    const id = await plan(cookie);
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.fallback.deadline).toEqual({ kind: 'relative', minutes: 30 });
  });

  it('follows the user’s adjustments (shortened stops)', async () => {
    const cookie = await guestCookie();
    useModel(happy({ deadline: { kind: 'relative', minutes: 30, time: null, day: null } }));
    const id = await plan(cookie);
    await post(cookie, `/api/workflows/${id}/adjust`, { action: 'shorten_stops' });
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.fallback.stops.map((s: { minutes: number }) => s.minutes)).toEqual([5, 5]);
  });

  it('a named start travels as a place, never as coordinates', async () => {
    const cookie = await guestCookie();
    useModel([
      tools(geocodeAvalon(), call('geocode_place', { query: 'Signal Hill', near: null })),
      tools(call('save_trip', proposal({ origin: { ref: 'place:2', label: 'Signal Hill' } }))),
    ]);
    const id = await plan(cookie, 'From Signal Hill to Avalon Mall', { location: null });
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.status).toBe('awaiting_confirmation');
    expect(wf.fallback.origin).toMatchObject({
      kind: 'place',
      placeId: 'ChIJfixture_signal',
      label: 'Signal Hill',
    });
  });
});

describe('failure recovery (CP4 review §3)', () => {
  it('AI unavailable while maps work: the user keeps what was found and can plan manually', async () => {
    const cookie = await guestCookie();
    useModel([tools(geocodeAvalon()), new ProviderError('openai', 'unavailable')]);
    const id = await plan(cookie);
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.status).toBe('failed');
    expect(wf.error.retryable).toBe(true);
    expect(wf.manualAvailable).toBe(true);
    expect(wf.fallback.destination).toMatchObject({ placeId: 'ChIJfixture_avalon' });
    expect(wf.request).toBe(MULTI);
  });

  it('maps unavailable too: manual planning is not offered', async () => {
    const cookie = await guestCookie();
    useModel([tools(geocodeAvalon()), new ProviderError('openai', 'unavailable')]);
    const id = await plan(cookie);
    await pool.query(
      `INSERT INTO provider_usage_daily (sku, usage_day, call_count)
       VALUES ('places_autocomplete', (now() AT TIME ZONE 'utc')::date, $1)`,
      [env.MAPS_DAILY_CAP_AUTOCOMPLETE],
    );
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.manualAvailable).toBe(false);
  });

  it('a failed or unfinished plan is never saved', async () => {
    setFaultFixture({ tool: 'compute_route', mode: 'always' });
    const cookie = await guestCookie();
    useModel([tools(geocodeAvalon()), tools(routeToAvalon())]);
    const id = await plan(cookie);
    expect((await getWf(cookie, id)).body.workflow.status).toBe('failed');
    const res = await post(cookie, '/api/trips', { workflowId: id });
    expect(res.status).toBeGreaterThanOrEqual(400);
    const trips = await pool.query('SELECT count(*)::int AS n FROM trips');
    expect(trips.rows[0].n).toBe(0);
  });

  it('steps the planner corrected itself are marked as recovered, not as errors', async () => {
    const cookie = await guestCookie();
    const guess = call('compute_route', {
      origin: 'CURRENT_LOCATION',
      stops: [],
      destination: 'place:2',
      avoid_tolls: null,
      avoid_highways: null,
    });
    useModel([
      tools(call('geocode_place', { query: 'Avalon Mall', near: 'CURRENT_LOCATION' }), guess),
      tools(call('save_trip', proposal())),
    ]);
    const id = await plan(cookie, 'Take me to Avalon Mall');
    const wf = (await getWf(cookie, id)).body.workflow;
    expect(wf.status).toBe('awaiting_confirmation');
    expect(wf.steps[1]).toMatchObject({ status: 'failed', error: 'unknown_ref', recovered: true });
  });

  it('fault injection cannot be switched on in production', async () => {
    const { EnvSchema } = await import('../../src/config/env.js');
    const base = { ...process.env, NODE_ENV: 'production', FAULT_INJECT: 'compute_route:once' };
    expect(EnvSchema.safeParse(base).success).toBe(false);
    expect(EnvSchema.safeParse({ ...base, FAULT_INJECT: undefined }).success).toBe(true);
  });
});

describe('deadline rules (DEC-45)', () => {
  it('an absolute deadline stays fixed when the plan changes; a relative one is counted from the new plan time', async () => {
    const cookie = await guestCookie();
    useModel(happy({ deadline: { kind: 'clock', time: '23:59', day: 'tomorrow', minutes: null } }));
    const id = await plan(cookie);
    const before = (await getWf(cookie, id)).body.workflow.plan.agent.feasibility.deadline;
    const adj = await post(cookie, `/api/workflows/${id}/adjust`, {
      action: 'skip_stop',
      stopIndex: 0,
    });
    expect(adj.body.plan.agent.feasibility.deadline).toBe(before);

    const cookie2 = await guestCookie();
    useModel(happy({ deadline: { kind: 'relative', minutes: 90, time: null, day: null } }));
    const id2 = await plan(cookie2);
    const adj2 = await post(cookie2, `/api/workflows/${id2}/adjust`, {
      action: 'skip_stop',
      stopIndex: 0,
    });
    const p = adj2.body.plan;
    expect(Date.parse(p.agent.feasibility.deadline)).toBe(Date.parse(p.computedAt) + 90 * 60_000);
  });
});
