import { expect, test } from '@playwright/test';

test('landing page loads without an install requirement', async ({ page }) => {
  await page.goto('/');

  await expect(page).toHaveTitle(/Field\/Link · Live Incident Response/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText(/No app to install/)).toBeVisible();
});
