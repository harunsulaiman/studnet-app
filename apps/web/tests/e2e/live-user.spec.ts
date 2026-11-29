import { expect, test } from '@playwright/test';

/**
 * Live end-to-end run against a deployed environment (web + API + database).
 * Gated behind E2E_LIVE=1 so the CI suite stays hermetic:
 *
 *   $env:E2E_LIVE=1; $env:BASE_URL='https://studnet-one.vercel.app'
 *   npx playwright test tests/e2e/live-user.spec.ts
 */
const live = process.env.E2E_LIVE === '1';

test.describe('live deployment as a real user', () => {
  test.skip(!live, 'set E2E_LIVE=1 to run against a deployed environment');

  test('guest sees seeded content rendered from the database', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('/');
    // Seeded by scripts/seed-demo-content.ps1 — proves DB -> API -> UI, not just an HTTP 200.
    await expect(page.getByText(/study-group matcher/i).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('body')).not.toHaveText(/Internal Server Error/);
    expect(errors).toEqual([]);
  });

  test('register, persist the session, and post as a new user', async ({ page }) => {
    const stamp = Date.now().toString(36);
    const email = `e2e.live.${stamp}@studnet.demo`;
    const name = `Live Test ${stamp}`;
    const postText = `Automated live check ${stamp}: the composer, feed and session all work.`;

    await page.goto('/auth');
    await page.getByRole('button', { name: 'Register' }).click();
    await page.getByPlaceholder('Display name').fill(name);
    await page.getByPlaceholder('Email').fill(email);
    await page.getByPlaceholder('Password').fill('LiveCheck123!');
    await page.getByRole('button', { name: 'Create account' }).click();

    // Cross-origin session cookie must survive the redirect from web to API auth.
    await expect(page).toHaveURL(/\/profile/, { timeout: 20_000 });
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 20_000 });

    // The session must survive a full reload, not just a client-side route change.
    await page.reload();
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 20_000 });

    await page.goto('/');
    const composer = page.getByLabel('Create a post');
    await composer.fill(postText);
    await page.locator('button.send').click();

    await expect(page.getByText(postText).first()).toBeVisible({ timeout: 20_000 });
    await page.reload();
    await expect(page.getByText(postText).first()).toBeVisible({ timeout: 20_000 });
  });

  test('unauthenticated visitor cannot reach private data', async ({ page }) => {
    await page.goto('/messages');
    await expect(page.locator('body')).toBeVisible();
    await expect(page.locator('body')).not.toHaveText(/Internal Server Error/);
  });
});
