import { expect, test } from '@playwright/test';

// LIVE journeys through AI planning: real OpenAI (about 4 requests) and real Google calls
// per test. Run on purpose with `npm run e2e`; not part of CI.

test.describe('AI planning (Capability A, live)', () => {
  test.setTimeout(60_000);

  test('a guest describes a two-stop trip, sees the steps and plan, and saves it', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('tab', { name: 'Ask HariNav (AI)' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(page.getByText(/Starting from your current location/)).toBeVisible();
    await page
      .getByLabel('Trip request')
      .fill('Drive me to Avalon Mall, and stop for gas and then coffee on the way.');
    await page.getByRole('button', { name: 'Plan with AI' }).click();

    const steps = page.getByRole('list', { name: 'Planning steps' });
    await expect(steps.getByText(/Searched for/)).toBeVisible({ timeout: 20_000 });
    const summary = page.locator('.summary');
    await expect(summary.getByText('Route summary')).toBeVisible({ timeout: 30_000 });
    await expect(summary.getByText(/10 min stop \(estimated\)/).first()).toBeVisible();
    // Start → gas → coffee → mall: three legs. (Assumptions vary by run and may be empty.)
    await expect(summary.locator('.legs li')).toHaveCount(3);

    await page.getByRole('button', { name: 'Save trip for later' }).click();
    await expect(
      page.getByTestId('trip-detail').getByText('Saved plan', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/2 stop\(s\)/)).toBeVisible();
  });

  test('an ambiguous request asks a question, and the manual planner is one click away', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByLabel('Trip request').fill('Head to the mall, and I need gas on the way.');
    await page.getByRole('button', { name: 'Plan with AI' }).click();
    const clarify = page.locator('.clarify');
    await expect(clarify.locator('.question')).toBeVisible({ timeout: 30_000 });
    await expect(clarify.locator('.question')).not.toHaveText(/place:\d/);
    await expect(clarify.locator('.candidate').first()).toBeVisible();

    await page.getByRole('button', { name: 'Plan it myself' }).click();
    await expect(page.getByRole('heading', { name: 'Plan a trip' })).toBeVisible();
  });
});
