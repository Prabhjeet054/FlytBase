import { expect, test } from '@playwright/test';
import { setNetwork } from '../helpers/network.js';

test('reports offline and restores online', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Network emulation uses the Chromium CDP session');

  await page.goto('/');
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);

  await setNetwork(page, 'offline');
  try {
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  } finally {
    await setNetwork(page, 'good');
  }

  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(true);
});
