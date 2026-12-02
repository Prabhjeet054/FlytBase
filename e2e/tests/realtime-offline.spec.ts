import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';
import { setNetwork } from '../helpers/network.js';

test('pixel-7 queues message offline ("Sending…") and delivers once on reconnect ("Sent")', async ({
  browser,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'pixel-7',
    'Offline message outbox test targets the pixel-7 mobile project',
  );
  test.setTimeout(60_000);

  const contexts: BrowserContext[] = [];
  let ownerPage: Page | undefined;
  let mobilePage: Page | undefined;

  try {
    const ownerContext = await browser.newContext(devices['Desktop Chrome']);
    contexts.push(ownerContext);
    ownerPage = await ownerContext.newPage();

    const { incidentId, inviteUrl } = await createIncidentAsOperator(ownerPage);
    await ownerPage.goto(`/ops/incidents/${incidentId}`);
    await expect(ownerPage.locator('.incident-workspace')).toHaveAttribute(
      'data-connection-state',
      'connected',
      { timeout: 10_000 },
    );

    const mobileContext = await browser.newContext(devices['Pixel 7']);
    contexts.push(mobileContext);
    mobilePage = await mobileContext.newPage();
    await mobilePage.goto(inviteUrl);
    await mobilePage.getByLabel('Your name').fill('Mobile Responder');
    await mobilePage.getByRole('button', { name: 'Fire', exact: true }).click();
    await mobilePage.getByRole('button', { name: 'On scene (phone)' }).click();
    await mobilePage.getByRole('button', { name: 'Join incident' }).click();
    await mobilePage.waitForURL(/\/i\/[^/]+$/);

    await mobilePage
      .getByRole('dialog', { name: 'Quick map guide' })
      .getByRole('button', { name: 'Skip' })
      .click();
    const notNow = mobilePage.getByRole('button', { name: 'Not now' });
    if (await notNow.isVisible()) {
      await notNow.click();
    }

    await mobilePage.getByRole('tab', { name: 'Messages' }).click();
    const mobileSheet = mobilePage.locator('.bottom-sheet');
    const messageInput = mobileSheet.locator('#quick-message');
    await messageInput.scrollIntoViewIfNeeded();
    await expect(messageInput).toBeVisible();

    const uniqueBody = `Offline mobile alert ${Date.now()}`;

    // Go offline on Pixel 7
    await setNetwork(mobilePage, 'offline');
    await expect.poll(() => mobilePage!.evaluate(() => navigator.onLine)).toBe(false);

    await messageInput.fill(uniqueBody);
    await mobileSheet.getByRole('button', { name: 'Send message' }).click();

    // Immediately shows "Sending…" in the UI while offline, and owner has not received it
    const mobileMessage = mobileSheet.locator('.message-row').filter({ hasText: uniqueBody });
    const ownerMessages = ownerPage.locator('.right-panel .message-row').filter({
      hasText: uniqueBody,
    });
    await expect(mobileMessage).toHaveCount(1);
    await expect(mobileMessage).toContainText('Sending…');
    await expect(ownerMessages).toHaveCount(0);

    // Come back online -> outbox flushes -> shows "Sent" and owner receives it once
    await setNetwork(mobilePage, 'good');
    await expect.poll(() => mobilePage!.evaluate(() => navigator.onLine)).toBe(true);

    await expect(mobileMessage).toContainText('Sent', { timeout: 10_000 });
    await expect(mobileMessage).toHaveCount(1);
    await expect(ownerMessages).toHaveCount(1, {
      timeout: 10_000,
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
