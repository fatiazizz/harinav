import { expect, test, type Page } from '@playwright/test';

// UAT-001 regression: place suggestions keep a geographic context that is
// separate from the trip origin. Live Google calls (about 12 per run).
// Test position (playwright.config.ts): St. John's, NL (47.57, -52.73).

function captureSearches(page: Page) {
  const searches: URL[] = [];
  const areas: string[] = [];
  page.on('request', (r) => {
    const url = new URL(r.url());
    if (url.pathname === '/api/places/autocomplete') searches.push(url);
    if (url.pathname.endsWith('/area')) areas.push(url.pathname);
  });
  return { searches, areas, last: () => searches[searches.length - 1]! };
}

async function search(page: Page, field: string, text: string) {
  const box = page.getByRole('combobox', { name: field });
  await box.fill(text);
  await expect(page.getByRole('listbox')).toBeVisible();
  return page.getByRole('listbox').getByRole('option');
}

test.describe('with location permission granted', () => {
  test('1. current-location origin: suggestions are ranked near the user', async ({ page }) => {
    const cap = captureSearches(page);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Plan it myself' }).click();
    await expect(page.getByText(/Location found/)).toBeVisible(); // already granted: no click needed
    const options = await search(page, 'Destination', 'ymca');
    expect(cap.last().searchParams.get('lat')).toBe('47.57');
    expect(cap.last().searchParams.get('lng')).toBe('-52.73');
    await expect(options.first()).toContainText("St. John's");
  });

  test('2. switching to "Choose a place" keeps the location context (the UAT-001 steps)', async ({
    page,
  }) => {
    const cap = captureSearches(page);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Plan it myself' }).click();
    await page.getByRole('radio', { name: 'My current location' }).click();
    await expect(page.getByText(/Location found/)).toBeVisible();
    await page.getByRole('radio', { name: 'Choose a place' }).click();
    const options = await search(page, 'Starting point', 'ymca');
    expect(cap.last().searchParams.get('lat')).toBe('47.57');
    await expect(options.first()).toContainText("St. John's");
  });

  test('4. after choosing a manual origin elsewhere, later searches are ranked near it', async ({
    page,
  }) => {
    const cap = captureSearches(page);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Plan it myself' }).click();
    await page.getByRole('radio', { name: 'Choose a place' }).click();
    const origins = await search(page, 'Starting point', 'Union Station Toronto');
    await origins.first().click();
    await expect.poll(() => cap.areas.length).toBe(1); // one area lookup for the manual origin
    const options = await search(page, 'Destination', 'ymca');
    expect(Number(cap.last().searchParams.get('lat'))).toBeCloseTo(43.65, 1);
    await expect(options.first()).toContainText('ON, Canada'); // Greater Toronto Area, not St. John's
  });

  test('5. an explicit city or country in the search still wins', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('tab', { name: 'Plan it myself' }).click();
    await expect(page.getByText(/Location found/)).toBeVisible();
    const options = await search(page, 'Destination', 'YMCA Hong Kong');
    await expect(options.first()).toContainText('Hong Kong');
  });

  test('6. revoking permission drops the location context', async ({ page, context }) => {
    const cap = captureSearches(page);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Plan it myself' }).click();
    await expect(page.getByText(/Location found/)).toBeVisible();
    await context.clearPermissions();
    await page.getByRole('radio', { name: 'Choose a place' }).click();
    await page.getByRole('combobox', { name: 'Starting point' }).fill('ymca');
    await expect.poll(() => cap.searches.length).toBe(1);
    expect(cap.last().searchParams.get('lat')).toBeNull();
  });
});

test.describe('without location permission', () => {
  test.use({ permissions: [] });

  test('3. manual origin: no location is sent until a place gives an area', async ({ page }) => {
    const cap = captureSearches(page);
    await page.goto('/');
    await page.getByRole('tab', { name: 'Plan it myself' }).click();
    await page.getByRole('radio', { name: 'Choose a place' }).click();
    const origins = await search(page, 'Starting point', 'Signal Hill St. Johns');
    expect(cap.last().searchParams.get('lat')).toBeNull();
    await origins.first().click();
    await expect.poll(() => cap.areas.length).toBe(1);
    await search(page, 'Destination', 'ymca');
    expect(cap.last().searchParams.get('lat')).toBe('47.57');
  });
});
