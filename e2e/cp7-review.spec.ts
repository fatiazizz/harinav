import { expect, test, type Page, type Request, type Route } from '@playwright/test';

// CP7 review corrections and enhancements in a real browser: R02 (manual deadlines),
// R04 (navigation between views), R09 (start vs save), E01 (plan again), E02 (routes),
// E03 (saved places), E04 (trip names). The HariNav API is MOCKED inside the browser and
// the Google map script is blocked: NO OpenAI or Google calls. These prove the client;
// the server behaviour is proven by the server's integration tests.

const WF = '00000000-0000-4000-8000-0000000000c1';
const TRIP = '00000000-0000-4000-8000-0000000000c2';
const synthetic = { lat: 47.56, lng: -52.75 }; // a synthetic point in St. John's

const point = (kind: 'origin' | 'destination', label: string) => ({
  kind,
  label,
  displayName: kind === 'origin' ? null : label,
  placeId: kind === 'origin' ? null : 'ChIJmock_dest',
  location: synthetic,
  category: null,
  durationMinutes: null,
  durationSource: null,
});

const basePlan = (over: Record<string, unknown> = {}) => ({
  version: 1,
  source: 'manual',
  points: [point('origin', 'Current location'), point('destination', 'Signal Hill')],
  legs: [{ distanceMeters: 4000, durationSeconds: 600 }],
  encodedPolyline: '',
  trafficAware: true,
  options: { avoidTolls: false, avoidHighways: false },
  totals: {
    distanceMeters: 4000,
    drivingSeconds: 600,
    stopMinutes: 0,
    totalSeconds: 600,
    departureTime: '2026-12-21T15:00:00.000Z',
    eta: '2026-12-21T15:10:00.000Z',
  },
  computedAt: '2026-12-21T15:00:00.000Z',
  deadline: null,
  feasibility: { status: 'no_deadline' },
  ...over,
});

const routeOptions = [
  { encodedPolyline: '', distanceMeters: 4000, durationSeconds: 600, isDefault: true },
  { encodedPolyline: '', distanceMeters: 4600, durationSeconds: 660, isDefault: false },
];

const trip = (over: Record<string, unknown> = {}) => ({
  id: TRIP,
  status: 'planned',
  retainInHistory: false,
  savedPlan: true,
  customName: null,
  title: 'Current location → Signal Hill',
  originLabel: 'Current location',
  destinationLabel: 'Signal Hill',
  plannedStopMinutes: 0,
  createdAt: '2026-12-21T15:00:00.000Z',
  startedAt: null,
  completedAt: null,
  stops: [],
  plan: null,
  ...over,
});

const signedIn = {
  sessionType: 'authenticated',
  expiresAt: '2026-12-28T15:00:00.000Z',
  user: { email: 'demo.user@example.test' },
  privacy: { saveTripHistory: true, savePreferences: false },
  guestTripsPending: false,
};
const guest = { ...signedIn, sessionType: 'guest', user: null, privacy: null };

type Handler = (req: Request, path: string) => unknown | undefined;

/** Mocks our API; `handle` answers what a test needs, everything else is a safe default. */
async function mockApi(page: Page, handle: Handler, session: unknown = guest) {
  const seen: { method: string; path: string; body: unknown }[] = [];
  await page.route('https://maps.googleapis.com/**', (r) => r.abort());
  await page.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    // The pattern also matches the app's own source files (e.g. /src/api/client.ts).
    if (!path.startsWith('/api/')) return route.continue();
    const body = req.postData() ? (JSON.parse(req.postData()!) as unknown) : null;
    seen.push({ method: req.method(), path, body });
    const json = (b: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    const answer = handle(req, path);
    if (answer !== undefined) return json(answer);
    if (path === '/api/health') {
      return json({
        status: 'ok',
        database: 'ok',
        providers: { googleMaps: 'configured', openai: 'configured' },
      });
    }
    if (path === '/api/session') return json(session);
    if (path === '/api/trips' && req.method() === 'GET') return json({ trips: [] });
    if (path === '/api/account/places') return json({ places: [] });
    if (path === '/api/places/autocomplete') return json({ suggestions: [] });
    return json({ error: { code: 'not_in_test', message: `not in this test: ${path}` } }, 500);
  });
  return seen;
}

const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test('R04: Home, Back and Close move between views without losing the planner draft', async ({
  page,
}) => {
  await mockApi(page, () => undefined);
  await page.goto('/');
  await page.getByLabel('Trip request').fill('Take me to Signal Hill by 5:30 pm');

  await mainNav(page).getByRole('button', { name: 'My trips' }).click();
  await expect(page.getByRole('heading', { name: 'My trips' })).toBeVisible();
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(page.getByLabel('Trip request')).toHaveValue('Take me to Signal Hill by 5:30 pm');

  await mainNav(page).getByRole('button', { name: 'My trips' }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByLabel('Trip request')).toHaveValue('Take me to Signal Hill by 5:30 pm');

  await mainNav(page).getByRole('button', { name: 'My trips' }).click();
  await page.getByRole('button', { name: 'HariNav home' }).click();
  await expect(page.getByLabel('Trip request')).toHaveValue('Take me to Signal Hill by 5:30 pm');
});

test('R02: the AI request’s deadline reaches the manual planner, and a conflict blocks the plan', async ({
  page,
}) => {
  const seen = await mockApi(page, (req, path) => {
    if (path === '/api/trips/plan') return { workflowId: WF, status: 'processing' };
    if (path === `/api/workflows/${WF}`) {
      return {
        workflow: {
          id: WF,
          status: 'awaiting_clarification',
          request: 'Take me to the mall by 5:30 pm',
          steps: [],
          plan: null,
          clarification: { question: 'Which mall do you mean?', candidates: [] },
          error: null,
          manualAvailable: true,
          fallback: {
            origin: null,
            destination: null,
            stops: [],
            avoidTolls: null,
            avoidHighways: null,
            deadline: { kind: 'clock', time: '17:30', day: 'today' },
          },
          canRetry: false,
          canClarify: true,
          timing: { turns: 1, aiMs: 1000 },
          model: 'mock',
        },
      };
    }
    if (path === '/api/places/autocomplete') {
      return {
        suggestions: [
          { placeId: 'ChIJmock_dest', mainText: 'Signal Hill', secondaryText: 'St. John’s, NL' },
        ],
      };
    }
    if (path === '/api/trips/plan/manual') {
      return {
        workflowId: WF,
        status: 'awaiting_confirmation',
        plan: basePlan({
          deadline: { kind: 'clock', time: '17:30', day: 'today' },
          feasibility: {
            status: 'infeasible',
            deadline: '2026-12-21T15:05:00.000Z',
            shortByMinutes: 5,
            alternatives: [],
          },
        }),
      };
    }
    return undefined;
  });
  await page.goto('/');
  await page.getByLabel('Trip request').fill('Take me to the mall by 5:30 pm');
  await page.getByRole('button', { name: 'Plan with AI' }).click();
  await page.getByTestId('manual-fallback').click();

  const deadline = page.getByTestId('deadline-fields');
  await expect(deadline.getByRole('combobox').first()).toHaveValue('clock');
  await expect(deadline.getByLabel('Time', { exact: true })).toHaveValue('17:30');

  await page.getByRole('combobox', { name: 'Destination' }).fill('Signal');
  await page.getByRole('listbox').getByRole('option').first().click();
  await page.getByRole('button', { name: 'Plan route' }).click();
  const sent = seen.find((s) => s.path === '/api/trips/plan/manual')!.body as Record<
    string,
    unknown
  >;
  expect(sent.deadline).toEqual({ kind: 'clock', time: '17:30', day: 'today' });
  expect(typeof sent.timeZone).toBe('string');

  await expect(page.getByTestId('deadline-check')).toContainText('misses your arrival time');
  await expect(page.getByRole('button', { name: 'Start navigation' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Save trip for later' })).toBeDisabled();
});

test('E02 + R09 + E04: choose a route, save it for later with a name, then rename it', async ({
  page,
}) => {
  let saved = trip();
  const seen = await mockApi(page, (req, path) => {
    if (path === '/api/places/autocomplete') {
      return {
        suggestions: [
          { placeId: 'ChIJmock_dest', mainText: 'Signal Hill', secondaryText: 'St. John’s, NL' },
        ],
      };
    }
    if (path === '/api/trips/plan/manual') {
      return {
        workflowId: WF,
        status: 'awaiting_confirmation',
        plan: basePlan({ routeOptions, selectedRoute: 0 }),
      };
    }
    if (path === `/api/workflows/${WF}/route`) {
      return {
        plan: basePlan({
          routeOptions,
          selectedRoute: 1,
          legs: [{ distanceMeters: 4600, durationSeconds: 660 }],
        }),
      };
    }
    if (path === '/api/trips' && req.method() === 'POST') {
      saved = trip({ customName: 'Lookout walk', title: 'Lookout walk' });
      return { trip: saved };
    }
    if (path === `/api/trips/${TRIP}` && req.method() === 'PATCH') {
      saved = trip({ customName: 'Sunday lookout', title: 'Sunday lookout' });
      return { trip: saved };
    }
    return undefined;
  });
  await page.goto('/');
  await page.getByRole('tab', { name: 'Plan it myself' }).click();
  await page.getByRole('radio', { name: 'Choose a place' }).click();
  await page.getByRole('combobox', { name: 'Starting point' }).fill('Signal');
  await page.getByRole('listbox').getByRole('option').first().click();
  await page.getByRole('combobox', { name: 'Destination' }).fill('Signal');
  await page.getByRole('listbox').getByRole('option').first().click();
  await page.getByRole('button', { name: 'Plan route' }).click();

  const routes = page.getByTestId('route-choice');
  await expect(routes.getByRole('radio')).toHaveCount(2);
  await routes.getByRole('radio').nth(1).click();
  await expect(routes.getByRole('radio').nth(1)).toBeChecked();
  expect(seen.find((s) => s.path === `/api/workflows/${WF}/route`)?.body).toMatchObject({
    index: 1,
  });

  await page.getByRole('button', { name: 'Name this trip' }).click();
  await page.getByLabel('Trip name (optional)').fill('Lookout walk');
  await page.getByRole('button', { name: 'Save trip for later' }).click();
  expect(seen.find((s) => s.path === '/api/trips' && s.method === 'POST')?.body).toEqual({
    workflowId: WF,
    name: 'Lookout walk',
  });
  const detail = page.getByTestId('trip-detail');
  await expect(detail.getByRole('heading', { name: /Lookout walk/ })).toBeVisible();
  // Saving never starts navigation.
  expect(seen.some((s) => s.path === '/api/trips/navigate')).toBe(false);

  await detail.getByRole('button', { name: 'Rename' }).click();
  await detail.getByLabel('Trip name').fill('Sunday lookout');
  await detail.getByRole('button', { name: 'Save name' }).click();
  await expect(detail.getByRole('heading', { name: /Sunday lookout/ })).toBeVisible();
  expect(seen.find((s) => s.method === 'PATCH')?.body).toEqual({ customName: 'Sunday lookout' });
});

test('E01: “Plan this trip again” fills the planner from a finished trip, from the current location', async ({
  page,
}) => {
  const done = trip({
    status: 'completed',
    savedPlan: false,
    retainInHistory: true,
    completedAt: '2026-12-21T16:00:00.000Z',
  });
  const seen = await mockApi(
    page,
    (req, path) => {
      if (path === '/api/trips' && req.method() === 'GET') return { trips: [done] };
      if (path === `/api/trips/${TRIP}`) return { trip: done };
      if (path === `/api/trips/${TRIP}/replan`) {
        return {
          draft: {
            origin: { kind: 'current' },
            destination: {
              placeId: 'ChIJmock_dest',
              label: 'Signal Hill',
              displayName: 'Signal Hill',
              secondaryText: '',
            },
            stops: [],
            avoidTolls: true,
            avoidHighways: false,
            name: null,
          },
        };
      }
      return undefined;
    },
    signedIn,
  );
  await page.goto('/');
  await mainNav(page).getByRole('button', { name: 'My trips' }).click();
  await page
    .getByTestId('trips-history')
    .getByRole('button', { name: 'Current location → Signal Hill', exact: true })
    .click();
  await page.getByRole('button', { name: 'Plan this trip again' }).click();
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Signal Hill');
  await expect(page.getByLabel('Avoid tolls')).toBeChecked();
  await expect(page.getByRole('radio', { name: 'My current location' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  // Nothing is planned or started until the user chooses.
  expect(seen.some((s) => s.path === '/api/trips/plan/manual')).toBe(false);
});

test('CP8-UAT-09: “Plan this trip again” shows the places’ real names, never the typed search text', async ({
  page,
}) => {
  const done = trip({
    status: 'completed',
    savedPlan: false,
    retainInHistory: true,
    completedAt: '2026-12-21T16:00:00.000Z',
  });
  await mockApi(
    page,
    (req, path) => {
      if (path === '/api/trips' && req.method() === 'GET') return { trips: [done] };
      if (path === `/api/trips/${TRIP}`) return { trip: done };
      if (path === `/api/trips/${TRIP}/replan`) {
        // As the server sends it: the user's typed label is kept but marked 'typed', and the
        // current Google name is fetched fresh (proven server-side in tripPlans.test.ts).
        return {
          draft: {
            origin: { kind: 'current' },
            destination: {
              placeId: 'ChIJmock_dest',
              label: 'signal h',
              labelSource: 'typed',
              displayName: 'Signal Hill National Historic Site',
              secondaryText: 'St. John’s, NL',
            },
            stops: [
              {
                placeId: 'ChIJmock_stop',
                label: 'tim hor',
                labelSource: 'typed',
                displayName: 'Tim Hortons',
                secondaryText: 'Water Street',
                category: 'coffee',
                minutes: 10,
              },
            ],
            avoidTolls: false,
            avoidHighways: false,
            name: null,
          },
        };
      }
      return undefined;
    },
    signedIn,
  );
  await page.goto('/');
  await mainNav(page).getByRole('button', { name: 'My trips' }).click();
  await page
    .getByTestId('trips-history')
    .getByRole('button', { name: 'Current location → Signal Hill', exact: true })
    .click();
  await page.getByRole('button', { name: 'Plan this trip again' }).click();
  await expect(page.getByRole('combobox', { name: 'Stop 1' })).toHaveValue('Tim Hortons');
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue(
    'Signal Hill National Historic Site',
  );
  // The typed fragments appear nowhere on the page (case-sensitive: "Tim Hortons" is fine).
  const shown = await page.locator('body').innerText();
  expect(shown).not.toContain('tim hor');
  expect(shown).not.toContain('signal h');
});

test('E03: saved places are offered in place fields and listed for a signed-in user', async ({
  page,
}) => {
  await mockApi(
    page,
    (_req, path) => {
      if (path === '/api/account/places') {
        return {
          places: [
            {
              id: '00000000-0000-4000-8000-0000000000d1',
              kind: 'home',
              label: 'Home',
              placeId: 'ChIJmock_home',
              updatedAt: '2026-12-21T15:00:00.000Z',
            },
            {
              id: '00000000-0000-4000-8000-0000000000d2',
              kind: 'favorite',
              label: 'Gym',
              placeId: 'ChIJmock_gym',
              updatedAt: '2026-12-21T15:00:00.000Z',
            },
          ],
        };
      }
      return undefined;
    },
    signedIn,
  );
  await page.goto('/');
  await page.getByRole('tab', { name: 'Plan it myself' }).click();
  await page.getByRole('combobox', { name: 'Destination' }).focus();
  await expect(page.getByRole('option', { name: /★ Home/ })).toBeVisible();
  await page.getByRole('combobox', { name: 'Destination' }).fill('gy');
  await page.getByRole('option', { name: /★ Gym/ }).click();
  await expect(page.getByRole('combobox', { name: 'Destination' })).toHaveValue('Gym');

  await mainNav(page).getByRole('button', { name: 'Saved places' }).click();
  const panel = page.getByTestId('saved-places');
  await expect(panel.getByText('Home', { exact: true })).toBeVisible();
  await expect(panel.getByText('★ Gym')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Set work' })).toBeVisible();
  await expect(panel).toContainText('never an address or coordinates');
});

test('E03: guests have no saved places view', async ({ page }) => {
  await mockApi(page, () => undefined);
  await page.goto('/');
  await expect(mainNav(page).getByRole('button', { name: 'Saved places' })).toHaveCount(0);
});
