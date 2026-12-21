import { expect, test, type Page, type Route } from '@playwright/test';

// Regression tests for CP4-02 (planner state lost when switching tabs) and the
// dedicated manual fallback. The planning API is MOCKED inside the browser and
// the Google map script is blocked, so these tests make NO OpenAI or Google
// calls. They prove the client's shared planner state, not the live integration.

const WF = '00000000-0000-4000-8000-0000000000aa';
const REQUEST = 'Drive me to Avalon Mall, stop for gas and then coffee. No tolls.';

const place = (id: string, label: string, name: string) => ({
  placeId: `ChIJmock_${id}`,
  label,
  displayName: name,
  secondaryText: 'St. John’s, NL',
});

const point = (
  kind: 'origin' | 'stop' | 'destination',
  label: string,
  name: string | null,
  minutes: number | null = null,
) => ({
  kind,
  label,
  displayName: name,
  placeId: name ? `ChIJmock_${label}` : null,
  location: { lat: 47.56, lng: -52.75 },
  category: kind === 'stop' ? (label === 'gas' ? 'gas_station' : 'coffee') : null,
  durationMinutes: minutes,
  durationSource: minutes ? 'estimated' : null,
});

const proposal = {
  version: 1,
  source: 'agent',
  points: [
    point('origin', 'Current location', null),
    point('stop', 'gas', 'Irving', 10),
    point('stop', 'coffee', 'Tim Hortons', 10),
    point('destination', 'Avalon Mall', 'Avalon Mall'),
  ],
  legs: [
    { distanceMeters: 1500, durationSeconds: 180 },
    { distanceMeters: 1500, durationSeconds: 180 },
    { distanceMeters: 2000, durationSeconds: 240 },
  ],
  encodedPolyline: '',
  trafficAware: true,
  options: { avoidTolls: true, avoidHighways: false },
  totals: {
    distanceMeters: 5000,
    drivingSeconds: 600,
    stopMinutes: 20,
    totalSeconds: 1800,
    departureTime: '2026-12-20T16:00:00.000Z',
    eta: '2026-12-20T16:30:00.000Z',
  },
  computedAt: '2026-12-20T16:00:00.000Z',
  agent: {
    assumptions: ['Picked the first gas and coffee stops along the route.'],
    feasibility: { status: 'no_deadline' },
    deadline: null,
    appliedPreferences: [{ key: 'avoid_tolls', value: true, source: 'request' }],
    notes: [],
  },
};

const handOver = {
  origin: { kind: 'current' },
  destination: place('avalon', 'Avalon Mall', 'Avalon Mall'),
  stops: [
    { ...place('gas', 'gas', 'Irving'), category: 'gas_station', minutes: 10 },
    { ...place('coffee', 'coffee', 'Tim Hortons'), category: 'coffee', minutes: 10 },
  ],
  avoidTolls: true,
  avoidHighways: false,
};

const view = (over: Record<string, unknown> = {}) => ({
  id: WF,
  status: 'awaiting_confirmation',
  request: REQUEST,
  steps: [
    { n: 1, tool: 'geocode_place', status: 'completed', summary: 'Searched for “Avalon Mall”' },
    {
      n: 2,
      tool: 'search_nearby_places',
      status: 'failed',
      summary: 'Held back until an earlier step finished (corrected automatically)',
      error: 'unknown_ref',
      recovered: true,
    },
    { n: 3, tool: 'compute_route', status: 'completed', summary: 'Direct route (first estimate)' },
    { n: 4, tool: 'save_trip', status: 'completed', summary: 'Final route with all stops' },
  ],
  plan: proposal,
  clarification: null,
  error: null,
  manualAvailable: true,
  fallback: handOver,
  canRetry: false,
  canClarify: false,
  timing: { turns: 4, aiMs: 5000 },
  model: 'mock',
  ...over,
});

interface Calls {
  aiStarts: number;
  saves: number;
  workflowReads: number;
  manualPlans: number;
}

async function mockApi(page: Page, workflow: () => Record<string, unknown>): Promise<Calls> {
  const calls: Calls = { aiStarts: 0, saves: 0, workflowReads: 0, manualPlans: 0 };
  await page.route('https://maps.googleapis.com/**', (r) => r.abort());
  await page.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'POST' && path === '/api/trips/plan') {
      calls.aiStarts++;
      return json({ workflowId: WF, status: 'processing' }, 202);
    }
    if (req.method() === 'GET' && path === `/api/workflows/${WF}`) {
      calls.workflowReads++;
      return json({ workflow: workflow() });
    }
    if (req.method() === 'POST' && path === '/api/trips') {
      calls.saves++;
      return json({ error: { code: 'not_in_test', message: 'not in this test' } }, 500);
    }
    if (req.method() === 'POST' && path === '/api/trips/plan/manual') {
      calls.manualPlans++;
      return json({ error: { code: 'not_in_test', message: 'not in this test' } }, 500);
    }
    if (path === '/api/places/autocomplete') return json({ suggestions: [] });
    if (req.method() === 'GET' && path === '/api/trips') return json({ trips: [] });
    return route.continue(); // health and session: no provider calls
  });
  return calls;
}

async function planWithAi(page: Page) {
  await page.goto('/');
  await page.getByLabel('Trip request').fill(REQUEST);
  await page.getByRole('button', { name: 'Plan with AI' }).click();
  await expect(page.locator('.summary').getByText('Route summary')).toBeVisible();
}

const manualTab = (page: Page) => page.getByRole('tab', { name: 'Plan it myself' });
const aiTab = (page: Page) => page.getByRole('tab', { name: 'Ask HariNav (AI)' });

test.describe('shared planner state (CP4-02, mocked API)', () => {
  test('top tab: a finished AI plan moves to the manual planner, and the AI plan is still there on return', async ({
    page,
  }) => {
    const calls = await mockApi(page, () => view());
    await planWithAi(page);
    // A step the planner corrected itself is muted, not an error.
    await expect(page.locator('.step--recovered')).toHaveCount(1);
    await expect(page.locator('.step--failed')).toHaveCount(0);

    await manualTab(page).click();
    await expect(page.getByTestId('ai-prefill-note')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Avalon Mall');
    await expect(page.getByRole('combobox', { name: 'Stop 1' })).toHaveValue('Irving');
    await expect(page.getByRole('combobox', { name: 'Stop 2' })).toHaveValue('Tim Hortons');
    await expect(page.locator('select').nth(0)).toHaveValue('gas_station');
    await expect(page.locator('select').nth(1)).toHaveValue('coffee');
    await expect(page.getByLabel('Minutes').nth(0)).toHaveValue('10');
    await expect(page.getByLabel('Avoid tolls')).toBeChecked();
    await expect(page.getByLabel('Avoid highways')).not.toBeChecked();
    await expect(page.getByRole('radio', { name: 'My current location' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    await aiTab(page).click();
    await expect(page.locator('blockquote.request')).toHaveText(REQUEST);
    await expect(page.locator('.summary').getByText('Route summary')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start navigation' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Save trip for later' })).toBeEnabled();

    // One AI run only; switching tabs reads our own server, never plans again or saves.
    expect(calls.aiStarts).toBe(1);
    expect(calls.saves).toBe(0);
    expect(calls.manualPlans).toBe(0);
  });

  test('manual edits are never overwritten silently', async ({ page }) => {
    let current = view();
    await mockApi(page, () => current);
    await planWithAi(page);
    await manualTab(page).click();
    await page.getByRole('button', { name: 'Remove stop 2' }).click();
    await page.getByLabel('Avoid highways').check();

    // Back and forth with the same AI plan: the edits stay, nothing is asked.
    await aiTab(page).click();
    await manualTab(page).click();
    await expect(page.getByRole('combobox', { name: 'Stop 2' })).toHaveCount(0);
    await expect(page.getByLabel('Avoid highways')).toBeChecked();
    await expect(page.locator('.transfer-offer')).toHaveCount(0);

    // The AI plan changes (e.g. stops shortened there): it is offered, not forced.
    current = view({
      fallback: { ...handOver, stops: handOver.stops.map((x) => ({ ...x, minutes: 5 })) },
    });
    await aiTab(page).click();
    await expect(page.locator('.summary').getByText('Route summary')).toBeVisible();
    await manualTab(page).click();
    await expect(page.getByRole('button', { name: 'Replace with the AI plan' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Stop 2' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Keep my changes' }).click();
    await expect(page.locator('.transfer-offer')).toHaveCount(0);
    await aiTab(page).click();
    await manualTab(page).click();
    await expect(page.locator('.transfer-offer')).toHaveCount(0); // not asked again
    await expect(page.getByRole('combobox', { name: 'Stop 2' })).toHaveCount(0);
    await expect(page.getByLabel('Avoid highways')).toBeChecked();
  });

  test('the user can choose to replace their edits with the AI plan', async ({ page }) => {
    let current = view();
    await mockApi(page, () => current);
    await planWithAi(page);
    await manualTab(page).click();
    await page.getByRole('button', { name: 'Remove stop 1' }).click();

    // Explicitly, at any time.
    await page.getByRole('button', { name: 'Use the AI plan again' }).click();
    await expect(page.getByRole('combobox', { name: 'Stop 1' })).toHaveValue('Irving');
    await expect(page.getByRole('combobox', { name: 'Stop 2' })).toHaveValue('Tim Hortons');

    // Or when offered after the AI plan changed.
    await page.getByRole('button', { name: 'Remove stop 2' }).click();
    current = view({
      fallback: { ...handOver, stops: handOver.stops.map((x) => ({ ...x, minutes: 5 })) },
    });
    await aiTab(page).click();
    await expect(page.locator('.summary').getByText('Route summary')).toBeVisible();
    await manualTab(page).click();
    await page.getByRole('button', { name: 'Replace with the AI plan' }).click();
    await expect(page.getByRole('combobox', { name: 'Stop 2' })).toHaveValue('Tim Hortons');
    await expect(page.getByLabel('Minutes').nth(1)).toHaveValue('5');
  });

  test('"Start over" and "Clear form" each reset only their own planner', async ({ page }) => {
    const calls = await mockApi(page, () => view());
    await planWithAi(page);
    await manualTab(page).click();
    await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Avalon Mall');

    await page.getByRole('button', { name: 'Clear form' }).click();
    await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('');
    await expect(page.getByRole('combobox', { name: 'Stop 1' })).toHaveCount(0);

    await aiTab(page).click();
    await expect(page.locator('.summary').getByText('Route summary')).toBeVisible();
    await page.getByRole('button', { name: 'Start over' }).click();
    // The typed request stays so it can be edited; the proposal is gone.
    await expect(page.getByLabel('Trip request')).toHaveValue(REQUEST);
    await expect(page.locator('.summary')).toHaveCount(0);
    expect(calls.saves).toBe(0);
  });
});

test.describe('dedicated manual fallback after an AI failure (mocked API)', () => {
  const failed = (manualAvailable: boolean) => () =>
    view({
      status: 'failed',
      plan: null,
      steps: [
        { n: 1, tool: 'geocode_place', status: 'completed', summary: 'Searched for “Avalon Mall”' },
        { n: 2, tool: 'compute_route', status: 'failed', summary: 'Failed: can be retried' },
      ],
      error: {
        code: 'provider_unavailable',
        message: 'A map service did not respond.',
        retryable: true,
      },
      canRetry: true,
      manualAvailable,
      fallback: {
        origin: null,
        destination: place('avalon', 'Avalon Mall', 'Avalon Mall'),
        stops: [],
        avoidTolls: null,
        avoidHighways: null,
      },
    });

  test('carries what the AI had verified into the manual planner', async ({ page }) => {
    const calls = await mockApi(page, failed(true));
    await page.goto('/');
    await page.getByLabel('Trip request').fill(REQUEST);
    await page.getByRole('button', { name: 'Plan with AI' }).click();
    await expect(page.locator('.step--failed')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Retry from where it stopped' })).toBeVisible();

    await page.getByTestId('manual-fallback').click();
    await expect(page.getByRole('heading', { name: 'Plan a trip' })).toBeVisible();
    await expect(manualTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Avalon Mall');

    // The failed AI run is still there to retry.
    await aiTab(page).click();
    await expect(page.getByRole('button', { name: 'Retry from where it stopped' })).toBeVisible();
    expect(calls.saves).toBe(0);
  });

  test('is not offered when the map services are unavailable too', async ({ page }) => {
    await mockApi(page, failed(false));
    await page.goto('/');
    await page.getByLabel('Trip request').fill(REQUEST);
    await page.getByRole('button', { name: 'Plan with AI' }).click();
    await expect(page.locator('.failure')).toBeVisible();
    await expect(page.getByTestId('manual-fallback')).toHaveCount(0);
    await expect(page.getByText(/Manual planning is not available right now/)).toBeVisible();
  });
});

test.describe('location sent with an AI request (CP4-05, mocked API)', () => {
  async function capturePlanBody(page: Page) {
    let body: { location: unknown } | null = null;
    await mockApi(page, () => view());
    await page.route('**/api/trips/plan', async (route) => {
      body = route.request().postDataJSON() as { location: unknown };
      await route.fallback();
    });
    return () => body;
  }

  test('with permission: the current position is sent (for map searches only)', async ({
    page,
  }) => {
    const body = await capturePlanBody(page);
    await page.goto('/');
    await expect(page.getByText(/Starting from your current location/)).toBeVisible();
    await page.getByLabel('Trip request').fill(REQUEST);
    await page.getByRole('button', { name: 'Plan with AI' }).click();
    await expect(page.locator('.summary')).toBeVisible();
    expect(body()).toMatchObject({ location: { lat: 47.5734, lng: -52.7329 } });
  });

  test.describe('without permission', () => {
    test.use({ permissions: [] });
    test('nothing is sent and the user is told to name a start', async ({ page }) => {
      const body = await capturePlanBody(page);
      await page.goto('/');
      await expect(page.getByText(/say where you are starting from/)).toBeVisible();
      await page.getByLabel('Trip request').fill(REQUEST);
      await page.getByRole('button', { name: 'Plan with AI' }).click();
      await expect(page.locator('.summary')).toBeVisible();
      expect(body()).toMatchObject({ location: null });
    });
  });
});

test('the AI plan says which saved preferences it used, in plain words (FR-28, mocked API)', async ({
  page,
}) => {
  await mockApi(page, () =>
    view({
      plan: {
        ...proposal,
        agent: {
          ...proposal.agent,
          appliedPreferences: [
            { key: 'avoid_tolls', value: false, source: 'request', overrides: true },
            { key: 'avoid_highways', value: true, source: 'saved' },
          ],
        },
      },
    }),
  );
  await planWithAi(page);
  await expect(page.getByText(/^Preferences used:/)).toHaveText(
    'Preferences used: Tolls allowed — your request for this trip; your saved setting “Avoiding tolls” is unchanged; Avoiding highways (saved preference)',
  );
});

test.describe('CP8 corrections (mocked API)', () => {
  test('UAT-05: after reordering stops by hand, the AI plan cannot be started; it can be restored', async ({
    page,
  }) => {
    const calls = await mockApi(page, () => view());
    await planWithAi(page);
    await manualTab(page).click();
    await page.getByRole('button', { name: 'Move stop 2 up' }).click();
    await expect(page.getByRole('combobox', { name: 'Stop 1' })).toHaveValue('Tim Hortons');

    await aiTab(page).click();
    await expect(page.getByTestId('ai-superseded')).toBeVisible();
    // Two different versions of the trip are never both actionable.
    await expect(page.getByRole('button', { name: 'Start navigation' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save trip for later' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Go to my edited trip' }).click();
    await expect(page.getByRole('combobox', { name: 'Stop 1' })).toHaveValue('Tim Hortons');
    await expect(page.getByTestId('needs-replan')).toHaveCount(0); // never planned yet

    await aiTab(page).click();
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Restore the AI plan' }).click();
    await expect(page.getByTestId('ai-superseded')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Start navigation' })).toBeEnabled();
    await manualTab(page).click();
    await expect(page.getByRole('combobox', { name: 'Stop 1' })).toHaveValue('Irving');
    // Only deterministic changes: no new AI run, nothing saved.
    expect(calls.aiStarts).toBe(1);
    expect(calls.saves).toBe(0);
  });

  test('UAT-07: an AI request limit keeps the request and offers planning by hand', async ({
    page,
  }) => {
    await page.route('https://maps.googleapis.com/**', (r) => r.abort());
    await page.route('**/api/trips/plan', (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'rate_limited',
            message:
              "This network has used this hour's AI planning requests. Please try again in about 14 minutes.",
            limit: 'ai_plan_ip',
            retryAfterSeconds: 840,
          },
        }),
      }),
    );
    await page.goto('/');
    await page.getByLabel('Trip request').fill(REQUEST);
    await page.getByRole('button', { name: 'Plan with AI' }).click();
    await expect(page.getByRole('alert')).toContainText('try again in about 14 minutes');
    await expect(page.getByLabel('Trip request')).toHaveValue(REQUEST);
    await page.getByTestId('ai-limited').getByRole('button', { name: 'Plan it myself' }).click();
    await expect(page.getByRole('combobox', { name: 'Destination' })).toBeVisible();
  });

  test('UAT-06: arriving right at the deadline is not called "0 min to spare"', async ({
    page,
  }) => {
    await mockApi(page, () =>
      view({
        plan: {
          ...proposal,
          agent: {
            ...proposal.agent,
            feasibility: { status: 'feasible', deadline: proposal.totals.eta, spareMinutes: 0 },
            deadline: { kind: 'relative', minutes: 30 },
          },
        },
      }),
    );
    await planWithAi(page);
    await expect(
      page.getByText(/right at your deadline, with less than a minute to spare/),
    ).toBeVisible();
    await expect(page.getByText(/0 min to spare/)).toHaveCount(0);
  });
});
