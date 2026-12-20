import { expect, test, type Page } from '@playwright/test';

// CP6 preference memory in a real browser against the running app and the
// development database. No Google or OpenAI calls (the map script is blocked).
// Accounts use unique addresses on the reserved `example.test` domain.

test.beforeEach(async ({ page }) => {
  await page.route('https://maps.googleapis.com/**', (r) => r.abort());
});

// One account for the whole file (sign-ups are rate-limited per address and hour);
// each test signs in. The tests run in order: the first one turns memory ON.
test.describe.configure({ mode: 'serial' });
const EMAIL = `e2e-${crypto.randomUUID()}@example.test`;
const PASSWORD = 'e2e password 123';

test.beforeAll(async ({ request }) => {
  const res = await request.post('/api/auth/register', {
    data: { email: EMAIL, password: PASSWORD, saveTripHistory: false, savePreferences: false },
    headers: { Origin: 'http://localhost:5173' },
  });
  expect(res.status()).toBe(201);
});

async function signIn(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in or create account' }).click();
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).last().click();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
}

test('memory OFF (the default): nothing can be saved, and the panel says why', async ({ page }) => {
  await signIn(page);
  await expect(page.getByTestId('prefs-off')).toBeVisible();
  const tolls = page.getByTestId('pref-avoid_tolls');
  await expect(tolls.getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(page.getByTestId('pref-status-avoid_tolls')).toHaveText('Not saved');

  // Turning memory on enables saving.
  await page.getByLabel(/Remember my route preferences/).check();
  await expect(page.getByTestId('prefs-off')).toBeHidden();
  await expect(tolls.getByRole('button', { name: 'Save' })).toBeEnabled();
});

test('save, change, turn off, turn on and delete a preference', async ({ page }) => {
  await signIn(page);
  const row = page.getByTestId('pref-preferred_stop_duration_minutes');
  const status = page.getByTestId('pref-status-preferred_stop_duration_minutes');

  await row.getByLabel('Usual stop time in minutes').fill('20');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(status).toHaveText('Saved: 20 min');

  await row.getByLabel('Usual stop time in minutes').fill('25');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(status).toHaveText('Saved: 25 min');

  await row.getByRole('button', { name: 'Turn off' }).click();
  await expect(status).toHaveText('Saved: 25 min (turned off)');
  await row.getByRole('button', { name: 'Turn on' }).click();
  await expect(status).toHaveText('Saved: 25 min');

  // An out-of-range value is refused by the server, with its message.
  await row.getByLabel('Usual stop time in minutes').fill('500');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(status).toHaveText('Saved: 25 min');

  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(status).toHaveText('Not saved');

  // Saved values survive a reload.
  const fuel = page.getByTestId('pref-preferred_fuel_type');
  await fuel.getByLabel('Fuel type').selectOption('electric');
  await fuel.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('pref-status-preferred_fuel_type')).toHaveText('Saved: Electric');
  await page.reload();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await expect(page.getByTestId('pref-status-preferred_fuel_type')).toHaveText('Saved: Electric');
});

test('guests see no preferences panel', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.badge').first()).toHaveText('Guest');
  await expect(page.getByRole('button', { name: 'Account', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Saved preferences' })).toHaveCount(0);
});
