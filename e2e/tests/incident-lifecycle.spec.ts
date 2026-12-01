import { devices, expect, test, type Page } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';

test('requires handover acceptance and closes participant access after ending', async ({
  browser,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'This command lifecycle uses Chromium.');
  test.setTimeout(120_000);

  const ownerContext = await browser.newContext(devices['Desktop Chrome']);
  const incomingContext = await browser.newContext(devices['Desktop Chrome']);
  const nextContext = await browser.newContext(devices['Desktop Chrome']);
  const ownerPage = await ownerContext.newPage();
  const incomingPage = await incomingContext.newPage();
  const nextPage = await nextContext.newPage();
  const serverURL = process.env.E2E_SERVER_URL ?? 'http://127.0.0.1:3001';

  try {
    const { incidentId, inviteUrl } = await createIncidentAsOperator(ownerPage);
    await ownerPage.goto(`/ops/incidents/${incidentId}`);
    await expect(ownerPage.getByRole('button', { name: 'Hand over command' })).toBeVisible();

    await joinParticipant(incomingPage, inviteUrl, 'Day commander');
    await ownerPage.getByRole('button', { name: 'Hand over command' }).click();
    await ownerPage.getByLabel('Choose the next commander').selectOption({
      label: 'Day commander · Management',
    });
    await ownerPage
      .getByLabel('Handover note')
      .fill(
        'Current situation: perimeter secure. Open issues: west gate. Pending requests: utility check.',
      );
    await ownerPage.getByRole('button', { name: 'Send handover' }).click();
    await expect(incomingPage.getByText('Command handover awaiting your acceptance')).toBeVisible();
    await expect(incomingPage.locator('.handover-offer-banner')).toContainText('west gate');
    await incomingPage.getByRole('button', { name: 'Accept command' }).click();
    await expect(incomingPage.getByRole('button', { name: 'Hand over command' })).toBeVisible();
    await expect(ownerPage.locator('.feed-list')).toContainText(
      'Command handed from Operator to Day commander',
    );

    await incomingPage.getByRole('button', { name: 'Hand over command' }).click();
    await incomingPage.getByLabel('Choose the next commander').selectOption('__new_commander__');
    await incomingPage
      .getByLabel('Handover note')
      .fill('Current situation: stable. Open issues: none. Pending requests: staffing confirmed.');
    await incomingPage.getByRole('button', { name: 'Send handover' }).click();
    const commanderInviteUrl = await incomingPage
      .locator('.handover-invite-result p')
      .first()
      .innerText();
    expect(commanderInviteUrl).toMatch(/\/j\/[A-Za-z0-9_-]{40,}$/);

    await joinParticipant(nextPage, commanderInviteUrl, 'Next commander');
    await expect(nextPage.getByText('Command handover awaiting your acceptance')).toBeVisible();
    await nextPage.getByRole('button', { name: 'Accept command' }).click();
    await expect(nextPage.getByRole('button', { name: 'End incident' })).toBeVisible();
    await expect(ownerPage.locator('.feed-list')).toContainText(
      'Command handed from Day commander to Next commander',
    );

    const oldSessionToken = await nextPage.evaluate(
      (key) => window.localStorage.getItem(key),
      `incident-session:${incidentId}`,
    );
    expect(oldSessionToken).toBeTruthy();
    await nextPage.getByRole('button', { name: 'End incident' }).click();
    await nextPage.getByLabel('Type END to confirm').fill('END');
    await nextPage.locator('.command-dialog').getByRole('button', { name: 'End incident' }).click();
    await expect(nextPage.locator('.incident-closed-screen')).toContainText(
      'by Next commander. Thank you.',
    );
    await expect(nextPage.locator('.map-panel')).toHaveCount(0);
    expect(
      await nextPage.evaluate(
        (key) => window.localStorage.getItem(key),
        `incident-session:${incidentId}`,
      ),
    ).toBeNull();
    expect(
      await nextPage.evaluate(
        (key) => window.localStorage.getItem(key),
        `closed-incident:${incidentId}`,
      ),
    ).toContain('Next commander');

    const oldSessionResponse = await request.get(`${serverURL}/api/incidents/${incidentId}/state`, {
      headers: { authorization: `Bearer ${oldSessionToken}` },
    });
    expect(oldSessionResponse.status()).toBe(410);

    const apiRequests: string[] = [];
    nextPage.on('request', (pageRequest) => {
      if (pageRequest.url().includes('/api/')) apiRequests.push(pageRequest.url());
    });
    await nextPage.reload();
    await expect(nextPage.locator('.incident-closed-screen')).toContainText(
      'by Next commander. Thank you.',
    );
    expect(apiRequests).toEqual([]);

    await ownerPage.getByRole('link', { name: 'Review' }).click();
    await expect(ownerPage.getByRole('heading', { name: 'Incident timeline' })).toBeVisible();
    await expect(ownerPage.locator('.review-timeline')).toContainText('Ownership Transferred');
    await expect(ownerPage.locator('.review-timeline')).toContainText('Incident Ended');
  } finally {
    await Promise.all([ownerContext.close(), incomingContext.close(), nextContext.close()]);
  }
});

async function joinParticipant(page: Page, inviteUrl: string, name: string) {
  await page.goto(inviteUrl);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Management', exact: true }).click();
  await page.getByRole('button', { name: 'Remote (command post / HQ)' }).click();
  await page.getByRole('button', { name: 'Join incident' }).click();
  await page.waitForURL(/\/i\/[^/]+$/);
  await expect(page.getByText('E2E operator incident', { exact: true })).toBeVisible();
  const skipCoach = page.getByRole('button', { name: 'Skip' });
  if (await skipCoach.isVisible().catch(() => false)) await skipCoach.click();
}
