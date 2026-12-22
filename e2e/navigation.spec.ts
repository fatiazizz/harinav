import { expect, test, type Route } from '@playwright/test';

// CP7 live navigation in a real browser. The browser's position comes from
// Playwright's geolocation override (the same mechanism as Chrome DevTools →
// Sensors → Location); there is no simulator in the app (DEC-08).

test('live: plan, start navigation, follow an update, reload, and end the trip', async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  // Planning as in guest-manual-plan.spec.ts (live Google Places and Routes).
  await page.goto('/');
  await page.getByRole('tab', { name: 'Plan it myself' }).click();
  await page.getByRole('radio', { name: 'My current location' }).click();
  await expect(page.getByText(/Location found/)).toBeVisible();
  await page.getByRole('button', { name: '+ Add a stop' }).click();
  await page.getByRole('combobox', { name: 'Stop 1' }).fill('Tim Hortons Water Street');
  await page.getByRole('listbox').getByRole('option').first().click();
  await page.locator('select').first().selectOption('coffee');
  await page.getByRole('combobox', { name: 'Destination' }).fill('Signal Hill');
  await page.getByRole('listbox').getByRole('option').first().click();
  await page.getByRole('button', { name: 'Plan route' }).click();
  await expect(page.locator('.summary').getByText('Route summary')).toBeVisible();
  // R09: start straight from the plan (nothing is kept as a saved plan).
  await page.getByRole('button', { name: 'Start navigation' }).click();
  const nav = page.getByTestId('navigation');
  await expect(nav.getByRole('heading', { name: 'Navigating' })).toBeVisible();
  await expect(page.getByTestId('nav-notice')).toContainText('Navigation started');
  await expect(page.getByTestId('nav-next')).toContainText('Next');
  await expect(page.getByTestId('nav-eta')).not.toHaveText('—');
  await expect(page.getByTestId('nav-stops').getByRole('listitem')).toHaveCount(2);

  // Move a little along the way; the next update (about 15 s) refreshes the view.
  await context.setGeolocation({ latitude: 47.57, longitude: -52.72, accuracy: 15 });
  // The server's view now reports the new fix's accuracy (±15 m instead of the start's ±20 m).
  await expect(page.getByTestId('nav-gps')).toHaveText(/Location ±15 m/, { timeout: 25_000 });

  // A reload restores the active session from the server.
  await page.reload();
  await expect(page.getByTestId('nav-resumed')).toBeVisible();
  await expect(page.getByTestId('nav-eta')).not.toHaveText('—');

  // End the trip (guest: not kept; route and positions deleted).
  page.on('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'End trip' }).click();
  await expect(page.getByTestId('trip-ended')).toContainText('Trip completed');
  await expect(page.getByTestId('navigation')).toHaveCount(0);
});

// ---------------------------------------------------------------- mocked API: what the user sees
const TRIP = '00000000-0000-4000-8000-0000000000bb';
const baseView = {
  tripId: TRIP,
  startedAt: '2026-12-21T15:00:00.000Z',
  route: {
    encodedPolyline: '_p~iF~ps|U_ulLnnqC',
    distanceMeters: 5000,
    durationSeconds: 600,
    trafficAware: true,
    computedAt: '2026-12-21T15:00:00.000Z',
  },
  stops: [
    {
      seq: 1,
      kind: 'stop',
      // CP8-UAT-09: what the user typed before picking the suggestion; never shown.
      label: 'tim hor',
      labelSource: 'typed',
      displayName: 'Tim Hortons',
      location: { lat: 47.56, lng: -52.71 },
      minutes: 10,
      status: 'pending',
    },
    {
      seq: 2,
      kind: 'destination',
      label: 'signal hill',
      displayName: 'Signal Hill',
      location: { lat: 47.57, lng: -52.68 },
      minutes: 0,
      status: 'pending',
    },
  ],
  next: {
    seq: 1,
    label: 'tim hor',
    labelSource: 'typed',
    displayName: 'Tim Hortons',
    kind: 'stop',
    status: 'pending',
  },
  eta: '2026-12-21T15:20:00.000Z',
  remainingDistanceM: 4200,
  remainingDrivingS: 500,
  remainingStopS: 600,
  deadline: { kind: 'relative', at: '2026-12-21T15:40:00.000Z', status: 'on_time', minutes: 20 },
  offRoute: { count: 0, needed: 3, thresholdM: 75, distanceM: 10 },
  reroutes: { count: 0, lastAt: null },
  accuracyM: 15,
  maxAccuracyM: 100,
  updateIntervalMs: 15000,
  notice: 'on_route',
  lastUpdateAt: '2026-12-21T15:05:00.000Z',
  arrivedAtDestination: false,
};

test('mocked: an active trip is resumed, and reroutes, deadlines and skips are explained', async ({
  page,
}) => {
  let view: Record<string, unknown> = baseView;
  const posted: string[] = [];
  await page.route('https://maps.googleapis.com/**', (r) => r.abort());
  await page.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const summary = {
      id: TRIP,
      status: 'active',
      retainInHistory: false,
      originLabel: 'Current location',
      destinationLabel: 'signal hill',
      plannedStopMinutes: 10,
      createdAt: '2026-12-21T14:55:00.000Z',
    };
    if (path === '/api/trips' && req.method() === 'GET') return json({ trips: [summary] });
    if (path === `/api/trips/${TRIP}`) return json({ trip: { ...summary, stops: [], plan: null } });
    if (path === `/api/trips/${TRIP}/navigation`) return json({ navigation: view });
    if (req.method() === 'POST' && path.startsWith(`/api/trips/${TRIP}/`)) {
      posted.push(path.replace(`/api/trips/${TRIP}/`, ''));
      if (path.endsWith('/location')) {
        view = {
          ...baseView,
          notice: 'rerouted',
          reroutes: { count: 1, lastAt: '2026-12-21T15:06:00.000Z' },
          deadline: { ...baseView.deadline, status: 'at_risk', minutes: 3 },
        };
      }
      if (path.endsWith('/skip')) {
        view = {
          ...baseView,
          notice: 'stop_skipped',
          stops: [{ ...baseView.stops[0], status: 'skipped' }, baseView.stops[1]],
          next: {
            seq: 2,
            label: 'signal hill',
            displayName: 'Signal Hill',
            kind: 'destination',
            status: 'pending',
          },
        };
      }
      return json({ navigation: view });
    }
    return route.continue();
  });

  await page.goto('/');
  await expect(page.getByTestId('nav-resumed')).toBeVisible();
  await expect(page.getByTestId('nav-next')).toContainText('Tim Hortons');
  await expect(page.getByTestId('nav-next')).not.toContainText('tim hor');
  await expect(page.getByRole('button', { name: 'Done at Tim Hortons' })).toBeVisible();

  // R04: leaving the navigation view does not end it; a banner leads back to it.
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: 'Plan' })
    .click();
  await expect(page.getByRole('tab', { name: 'Ask HariNav (AI)' })).toBeVisible();
  await expect(page.getByTestId('active-trip-banner')).toContainText('Trip in progress');
  await expect(page.getByTestId('navigation')).toBeHidden();
  await page.getByRole('button', { name: 'Return to navigation' }).click();
  await expect(page.getByTestId('navigation')).toBeVisible();
  await expect(page.getByTestId('active-trip-banner')).toHaveCount(0);
  await expect(page.getByTestId('nav-deadline')).toContainText(
    'your time window, counted from when you started',
  );
  await expect(page.getByTestId('nav-deadline')).toContainText('on time, 20 min to spare');

  // The first location update (sent about 2 s after the page opens) brings a reroute.
  await expect(page.getByTestId('nav-notice')).toHaveText(
    'New route from where you are, keeping your remaining stops in the same order.',
    { timeout: 10_000 },
  );
  await expect(page.getByTestId('nav-deadline')).toContainText('at risk: 3 min to spare');
  expect(posted).toContain('location');

  // Skipping needs the user's confirmation.
  let asked = '';
  page.once('dialog', (d) => {
    asked = d.message();
    void d.accept();
  });
  await page.getByRole('button', { name: 'Skip this stop' }).click();
  expect(asked).toContain('Skip Tim Hortons?');
  await expect(page.getByTestId('nav-next')).toContainText('Signal Hill');
  await expect(page.getByTestId('nav-stops').getByRole('listitem')).toHaveCount(1);
  expect(posted).toContain('stops/1/skip');
});

// Owner's final acceptance: on a short window (e.g. with DevTools open) the side panel is scrolled
// down to "End trip"; the end-of-trip message must still come into view, not stay above it.
test('mocked: the end-of-trip message is visible after ending from a scrolled panel', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  let ended = false;
  await page.route('https://maps.googleapis.com/**', (r) => r.abort());
  await page.route('**/api/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    const summary = {
      id: TRIP,
      status: ended ? 'completed' : 'active',
      retainInHistory: false,
      originLabel: 'Current location',
      destinationLabel: 'signal hill',
      plannedStopMinutes: 10,
      createdAt: '2026-12-21T14:55:00.000Z',
    };
    if (path === '/api/trips' && req.method() === 'GET')
      return json({ trips: ended ? [] : [summary] });
    if (path === `/api/trips/${TRIP}/navigation`) return json({ navigation: baseView });
    if (path === `/api/trips/${TRIP}/complete`) {
      ended = true;
      return json({ kept: false });
    }
    if (req.method() === 'POST' && path.startsWith(`/api/trips/${TRIP}/`))
      return json({ navigation: baseView });
    return route.continue();
  });

  await page.goto('/');
  await expect(page.getByTestId('nav-resumed')).toBeVisible();
  const endButton = page.getByRole('button', { name: 'End trip' });
  await endButton.scrollIntoViewIfNeeded();
  // The panel really is scrolled (otherwise this test would prove nothing).
  expect(await page.locator('aside.panel').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  page.once('dialog', (d) => void d.accept());
  await endButton.click();
  const message = page.getByTestId('trip-ended');
  await expect(message).toContainText(
    'Trip completed. It was not kept, as your history setting says, and its route and positions were deleted.',
  );
  await expect(message).toBeInViewport({ ratio: 1 });
});

// CP8-UAT-06 / DEC-61: an ETA on another calendar day shows its date; today's shows the time only.
test.describe('ETA dates (mocked API, St. John’s time)', () => {
  test.use({ timezoneId: 'America/St_Johns', locale: 'en-US' });

  for (const c of [
    // 23:40 NST on Mon 21 Dec; ETA 00:05 NST on Tue 22 Dec (03:35 UTC).
    { name: 'after midnight', eta: '2026-12-22T03:35:00.000Z', shown: '12:05 AM (Tue, Dec 22)' },
    // Same evening: no date.
    { name: 'the same day', eta: '2026-12-22T03:20:00.000Z', shown: '11:50 PM' },
  ]) {
    test(`navigation ETA ${c.name}: "${c.shown}"`, async ({ page }) => {
      await page.clock.setFixedTime(new Date('2026-12-22T03:10:00.000Z'));
      const view = { ...baseView, eta: c.eta, lastUpdateAt: '2026-12-22T03:09:00.000Z' };
      await page.route('https://maps.googleapis.com/**', (r) => r.abort());
      await page.route('**/api/**', async (route: Route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        const json = (body: unknown) =>
          route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(body),
          });
        if (path === '/api/trips' && req.method() === 'GET') {
          return json({
            trips: [
              {
                id: TRIP,
                status: 'active',
                retainInHistory: false,
                originLabel: 'Current location',
                destinationLabel: 'signal hill',
                plannedStopMinutes: 10,
                createdAt: '2026-12-22T03:00:00.000Z',
              },
            ],
          });
        }
        if (path.startsWith(`/api/trips/${TRIP}/`)) return json({ navigation: view });
        return route.continue();
      });
      await page.goto('/');
      await expect(page.getByTestId('nav-resumed')).toBeVisible();
      await expect(page.getByTestId('nav-eta')).toHaveText(c.shown);
    });
  }
});
