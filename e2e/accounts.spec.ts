import { expect, test } from '@playwright/test';

// CP5 account journeys in a real browser against the running app. No Google or
// OpenAI calls (the map script is blocked). Accounts are created in the
// development database with unique addresses on the reserved `example.test`
// domain, so they never mix with real accounts.

const PASSWORD = 'e2e password 123';
const email = () => `e2e-${crypto.randomUUID()}@example.test`;

test.beforeEach(async ({ page }) => {
  await page.route('https://maps.googleapis.com/**', (r) => r.abort());
});

test('register with privacy OFF by default, sign out, and sign back in', async ({ page }) => {
  const address = email();
  await page.goto('/');
  await expect(page.locator('.badge').first()).toHaveText('Guest');
  await page.getByRole('button', { name: 'Sign in or create account' }).click();
  await page.getByRole('tab', { name: 'Create account' }).click();

  // Both privacy choices are shown and start OFF (DEC-32).
  await expect(page.getByLabel(/Save my trip history/)).not.toBeChecked();
  await expect(page.getByLabel(/Remember my route preferences/)).not.toBeChecked();
  await page.getByLabel('Email').fill(address);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).last().click();
  await expect(page.locator('.topbar').getByText(address)).toBeVisible();

  await page.getByRole('button', { name: 'Account' }).click();
  await expect(page.getByLabel(/Save my trip history/)).not.toBeChecked();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('.badge').first()).toHaveText('Guest');

  // A wrong password gets a generic message.
  await page.getByRole('button', { name: 'Sign in or create account' }).click();
  await page.getByLabel('Email').fill(address);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).last().click();
  await expect(page.getByRole('alert')).toHaveText('The email or password is not correct.');

  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).last().click();
  await expect(page.locator('.topbar').getByText(address)).toBeVisible();
});

test('turning history on and off, with the "kept trips" explanation', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in or create account' }).click();
  await page.getByRole('tab', { name: 'Create account' }).click();
  await page.getByLabel('Email').fill(email());
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByLabel(/Save my trip history/).check();
  await page.getByRole('button', { name: 'Create account' }).last().click();
  await page.getByRole('button', { name: 'Account' }).click();
  await expect(page.getByLabel(/Save my trip history/)).toBeChecked();

  // Pretend two trips are kept, so the explanation appears (the real count is tested in the API).
  await page.route('**/api/account/privacy', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as object;
    await route.fulfill({ response: res, json: { ...body, keptTrips: 2 } });
  });
  await page.getByLabel(/Save my trip history/).uncheck();
  await expect(
    page.getByText(/Your 2 trips in history are kept until you delete them/),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Delete all my trip history' }).first(),
  ).toBeVisible();
});

test('guest trips after sign-in: nothing is selected or moved without the user', async ({
  page,
}) => {
  // The real migration is tested over HTTP (accounts.test.ts); here the dialog is checked.
  const migrated: unknown[] = [];
  await page.route('**/api/session', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { user: unknown };
    await route.fulfill({
      response: res,
      json: body.user ? { ...body, guestTripsPending: migrated.length === 0 } : body,
    });
  });
  await page.route('**/api/account/guest-trips', (route) =>
    route.fulfill({
      json: {
        trips: [
          {
            id: '00000000-0000-4000-8000-000000000001',
            status: 'planned',
            originLabel: 'Current location',
            destinationLabel: 'Avalon Mall',
            createdAt: new Date().toISOString(),
            stops: 2,
          },
          {
            id: '00000000-0000-4000-8000-000000000002',
            status: 'planned',
            originLabel: 'Current location',
            destinationLabel: 'Signal Hill',
            createdAt: new Date().toISOString(),
            stops: 0,
          },
        ],
      },
    }),
  );
  await page.route('**/api/account/guest-trips/migrate', async (route) => {
    migrated.push(route.request().postDataJSON());
    await route.fulfill({ json: { moved: 1 } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in or create account' }).click();
  await page.getByRole('tab', { name: 'Create account' }).click();
  await page.getByLabel('Email').fill(email());
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).last().click();

  const dialog = page.getByRole('dialog', { name: 'Trips from before you signed in' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  for (const box of await dialog.getByRole('checkbox').all()) await expect(box).not.toBeChecked();
  const move = dialog.getByRole('button', { name: 'Move selected to my account' });
  await expect(move).toBeDisabled();

  await dialog.getByRole('checkbox').first().check();
  await move.click();
  await expect(dialog).toBeHidden();
  expect(migrated).toEqual([{ tripIds: ['00000000-0000-4000-8000-000000000001'] }]);
  // The page may still be refreshing its session; let that request finish quietly.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
