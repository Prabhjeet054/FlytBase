import { expect, test } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';

test('owner invite link and radio code join only the created incident', async ({
  page,
  browserName,
}) => {
  const { incidentId, inviteUrl, code } = await createIncidentAsOperator(page);
  await expect(page.locator('.invite-qr-panel img')).toBeVisible();
  await expect(page.locator('.invite-radio-code strong')).toHaveText(code);
  await expect(page.locator('.invite-list-item')).toContainText('E2E responders');

  if (browserName === 'chromium') {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(page.url()).origin,
    });
    await page.getByRole('button', { name: 'Copy link' }).click();
    await expect(page.locator('.invite-action-message')).toHaveText('Invite link copied.');
    const clipboardUrl = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardUrl).toMatch(/\/j\/[A-Za-z0-9_-]{40,}/);
    expect(clipboardUrl).toBe(inviteUrl);
  }

  await page.evaluate(() => window.localStorage.clear());
  const linkPage = await page.context().newPage();
  await linkPage.goto(inviteUrl);
  await linkPage.getByLabel('Your name').fill('Fire crew');
  await linkPage.getByRole('button', { name: 'Fire', exact: true }).click();
  await linkPage.getByRole('button', { name: 'Remote (command post / HQ)' }).click();
  await linkPage.getByLabel('Team / Crew (optional)').fill('Engine 2');
  await linkPage.getByRole('button', { name: 'Join incident' }).click();
  await expect(linkPage).toHaveURL(new RegExp(`/i/${incidentId}$`));
  await expect(linkPage.locator('.incident-status-pill')).toHaveText(/ACTIVE/);
  await expect(linkPage.getByText('E2E operator incident', { exact: true })).toBeVisible();
  await expect(linkPage.getByRole('heading', { name: 'Operator console' })).toHaveCount(0);

  const codePage = await page.context().newPage();
  await codePage.goto(new URL('/code', page.url()).toString());
  await codePage.getByLabel('6-character join code').fill(code);
  await codePage.getByLabel('Your name').fill('Utility crew');
  await codePage.getByRole('button', { name: 'Join incident' }).click();
  await expect(codePage).toHaveURL(new RegExp(`/i/${incidentId}$`));
  await expect(codePage.locator('.incident-status-pill')).toHaveText(/ACTIVE/);
  await expect(codePage.getByText('E2E operator incident', { exact: true })).toBeVisible();
});
