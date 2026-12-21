import { expect, test } from '@playwright/test';

// Journey: a guest plans a multi-stop trip with the manual planner and confirms it.
test('guest plans a trip with one stop, sees it on the map, and saves it for later', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Plan it myself' }).click();
  await expect(page.getByRole('heading', { name: 'Plan a trip' })).toBeVisible();
  await expect(page.locator('.badge').first()).toHaveText('Guest');

  // Current location (granted by the test browser).
  await page.getByRole('radio', { name: 'My current location' }).click();
  await expect(page.getByText(/Location found/)).toBeVisible();

  // One stop, picked from Google suggestions.
  await page.getByRole('button', { name: '+ Add a stop' }).click();
  await page.getByRole('combobox', { name: 'Stop 1' }).fill('Tim Hortons Water Street');
  await page.getByRole('listbox').getByRole('option').first().click();
  await page.locator('select').first().selectOption('coffee');

  await page.getByRole('combobox', { name: 'Destination' }).fill('Signal Hill');
  await page.getByRole('listbox').getByRole('option').first().click();

  await page.getByRole('button', { name: 'Plan route' }).click();
  const summary = page.locator('.summary');
  await expect(summary.getByText('Route summary')).toBeVisible();
  await expect(summary.getByText(/km/).first()).toBeVisible();
  await expect(summary.getByText(/Estimated arrival/)).toBeVisible();
  await expect(summary.getByText(/10 min stop \(estimated\)/)).toBeVisible();

  // The Google map is rendered with route markers (A, 1, B).
  await expect(page.locator('gmp-advanced-marker, .map [role="img"]').first()).toBeAttached({
    timeout: 15_000,
  });
  await page.waitForTimeout(1500); // let tiles finish drawing for the screenshot
  await page.screenshot({ path: 'test-results/guest-manual-plan.png' });

  // R09: saving for later is its own choice, separate from starting navigation.
  await page.getByRole('button', { name: 'Save trip for later' }).click();
  const detail = page.getByTestId('trip-detail');
  await expect(detail.getByText('Saved plan', { exact: true })).toBeVisible();
  await expect(
    detail.getByRole('heading', { name: /Current location → Signal Hill/ }),
  ).toBeVisible();

  // Reloading keeps the saved plan in this guest session (FR-01), under "Saved plans".
  await page.reload();
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('button', { name: 'My trips' })
    .click();
  await expect(
    page
      .getByTestId('trips-saved')
      .getByRole('button', { name: 'Current location → Signal Hill', exact: true }),
  ).toBeVisible();
});

test.describe('when location permission is denied', () => {
  test.use({ permissions: [] });

  test('explains it and offers a typed starting point (FR-04)', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('tab', { name: 'Plan it myself' }).click();
    await page.getByRole('radio', { name: 'My current location' }).click();
    await expect(page.getByRole('alert')).toContainText('Location permission was denied');
    await expect(page.getByRole('radio', { name: 'Choose a place' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByRole('combobox', { name: 'Starting point' })).toBeVisible();
    // Planning stays blocked until a starting point and destination are chosen.
    await expect(page.getByRole('button', { name: 'Plan route' })).toBeDisabled();
  });
});
