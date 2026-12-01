import { expect, test } from '@playwright/test';

function elapsedSeconds(value: string): number {
  const [hours, minutes, seconds] = value.split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds;
}

test('operator starts an incident with a shared labelled site map', async ({ page }) => {
  await page.goto('/ops');
  await page
    .getByLabel('Operator passcode')
    .fill(process.env.E2E_OPERATOR_PASSCODE ?? 'e2e-operator-passcode');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Operator console' })).toBeVisible();
  await page.getByRole('button', { name: 'Start incident' }).first().click();
  await page.getByLabel('Incident title').fill('Warehouse fire');
  await page.locator('#incident-site').selectOption('chemical-site');
  await page.getByRole('button', { name: 'Fire' }).click();
  await page
    .locator('.incident-create-card')
    .getByRole('button', { name: 'Start incident' })
    .click();

  await page.waitForURL(/\/ops\/incidents\/[0-9a-f-]+$/);
  await expect(page.locator('.incident-status-pill')).toHaveText(/ACTIVE/);
  await expect(page.getByText('Warehouse fire', { exact: true })).toBeVisible();
  const elapsed = page.locator('.incident-status-elapsed');
  await expect(elapsed).toHaveText(/\d{2}:\d{2}:\d{2}/);
  await expect(page.getByText('Tank 3', { exact: true })).toBeVisible();
  await expect(page.getByText('Building C', { exact: true })).toBeVisible();

  const elapsedBeforeWait = elapsedSeconds(await elapsed.innerText());
  await page.waitForTimeout(3_000);
  const elapsedAfterWait = elapsedSeconds(await elapsed.innerText());
  expect(elapsedAfterWait - elapsedBeforeWait).toBeGreaterThanOrEqual(2);
  expect(elapsedAfterWait - elapsedBeforeWait).toBeLessThanOrEqual(4);

  const incidentId = new URL(page.url()).pathname.split('/').at(-1);
  if (!incidentId) throw new Error('Owner view is missing the incident ID');
  await page.goto(`/i/${incidentId}`);
  await expect(page.locator('.incident-status-pill')).toHaveText(/ACTIVE/);
  await expect(page.locator('.incident-status-elapsed')).toHaveText(/\d{2}:\d{2}:\d{2}/);
  await expect(page.getByText('Tank 3', { exact: true })).toBeVisible();
});
