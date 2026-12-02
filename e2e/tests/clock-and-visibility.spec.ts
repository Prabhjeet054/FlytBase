import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';

test.describe('clock sync and visibility heartbeats', () => {
  test('compensates for a 10-minute skewed Date across participants and own view', async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs once on Chromium desktop-chrome');
    test.setTimeout(60_000);

    const contexts: BrowserContext[] = [];

    try {
      const ownerContext = await browser.newContext(devices['Desktop Chrome']);
      contexts.push(ownerContext);
      const ownerPage = await ownerContext.newPage();

      const { incidentId, inviteUrl } = await createIncidentAsOperator(ownerPage);
      await ownerPage.goto(`/ops/incidents/${incidentId}`);
      await expect(ownerPage.locator('.incident-workspace')).toHaveAttribute(
        'data-connection-state',
        'connected',
        { timeout: 10_000 },
      );

      // Owner shares its position so the skewed client can inspect owner's position age later
      const ownerToken = await ownerPage.evaluate(
        (id) => window.sessionStorage.getItem(`incident-session:${id}`),
        incidentId,
      );
      expect(ownerToken).toBeTruthy();
      await ownerPage.evaluate(
        async ({ id, token }) => {
          await fetch(`http://127.0.0.1:3001/api/incidents/${id}/positions`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              lat: 37.4,
              lng: -121.9,
              source: 'gps',
              capturedAt: Date.now(),
            }),
          });
        },
        { id: incidentId, token: ownerToken! },
      );

      // Wait ~3.5s so owner's position age and incident elapsed time are >= 3s
      await ownerPage.waitForTimeout(3_500);

      // Second browser context with Date overridden to 10 minutes BEHIND real time
      const skewedContext = await browser.newContext(devices['Desktop Chrome']);
      contexts.push(skewedContext);
      await skewedContext.addInitScript((offsetMs: number) => {
        const RealDate = Date;
        class SkewedDate extends RealDate {
          constructor(...args: unknown[]) {
            if (args.length === 0) {
              super(RealDate.now() + offsetMs);
            } else if (args.length === 1) {
              super(args[0] as number | string | Date);
            } else {
              super(
                args[0] as number,
                args[1] as number,
                (args[2] as number | undefined) ?? 1,
                (args[3] as number | undefined) ?? 0,
                (args[4] as number | undefined) ?? 0,
                (args[5] as number | undefined) ?? 0,
                (args[6] as number | undefined) ?? 0,
              );
            }
          }
          static override now() {
            return RealDate.now() + offsetMs;
          }
        }
        window.Date = SkewedDate as unknown as DateConstructor;
      }, -10 * 60_000);

      const skewedPage = await skewedContext.newPage();
      await skewedPage.goto(inviteUrl);
      await skewedPage.getByLabel('Your name').fill('Skewed Phone');
      await skewedPage.getByRole('button', { name: 'Fire', exact: true }).click();
      await skewedPage.getByRole('button', { name: 'On scene (phone)' }).click();
      await skewedPage.getByRole('button', { name: 'Join incident' }).click();
      await skewedPage.waitForURL(/\/i\/[^/]+$/);

      await skewedPage
        .getByRole('dialog', { name: 'Quick map guide' })
        .getByRole('button', { name: 'Skip' })
        .click();
      const notNow = skewedPage.getByRole('button', { name: 'Not now' });
      if (await notNow.isVisible()) {
        await notNow.click();
      }

      await expect(skewedPage.locator('.incident-workspace')).toHaveAttribute(
        'data-connection-state',
        'connected',
        { timeout: 10_000 },
      );

      // Skewed client reports its position with its skewed Date.now() (-10 min)
      const skewedToken = await skewedPage.evaluate(
        (id) => window.localStorage.getItem(`incident-session:${id}`),
        incidentId,
      );
      expect(skewedToken).toBeTruthy();
      await skewedPage.evaluate(
        async ({ id, token }) => {
          await fetch(`http://127.0.0.1:3001/api/incidents/${id}/positions`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              lat: 37.402,
              lng: -121.902,
              source: 'gps',
              capturedAt: Date.now(),
            }),
          });
        },
        { id: incidentId, token: skewedToken! },
      );

      // Owner sees Skewed Phone as Live with a fresh position age (not "10m ago")
      const skewedRowOnOwner = ownerPage.locator('.roster-person-row').filter({
        has: ownerPage.locator('.roster-person-copy > strong', { hasText: 'Skewed Phone' }),
      });
      await expect(skewedRowOnOwner.locator('.freshness')).toHaveText('Live', { timeout: 10_000 });
      await expect(skewedRowOnOwner).toContainText(/Position \d+s ago/, { timeout: 10_000 });
      await expect(skewedRowOnOwner).not.toContainText('10m ago');

      // Skewed client's own view shows accurate elapsed time (> 00:00:00) and accurate owner age (>= 3s)
      const elapsedText = await skewedPage.locator('.incident-status-elapsed').innerText();
      expect(elapsedText).not.toBe('00:00:00');

      const peopleTab = skewedPage.getByRole('tab', { name: 'People' });
      if (await peopleTab.count()) {
        await peopleTab.click();
      }
      const ownerRowOnSkewed = skewedPage.locator('.roster-person-row').filter({
        has: skewedPage.locator('.roster-person-copy > strong', { hasText: 'Operator' }),
      });
      await expect(ownerRowOnSkewed).toContainText(/Position ([3-9]|[1-5]\d)s ago/, {
        timeout: 10_000,
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });

  test('records visibility hidden heartbeats when visibilitychange fires', async ({
    browser,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Runs once on Chromium desktop-chrome');
    test.setTimeout(60_000);

    const contexts: BrowserContext[] = [];
    let ownerPage: Page | undefined;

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
      const mobilePage = await mobileContext.newPage();
      await mobilePage.goto(inviteUrl);
      await mobilePage.getByLabel('Your name').fill('Responder Vis');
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

      const responderRow = ownerPage.locator('.roster-person-row').filter({
        has: ownerPage.locator('.roster-person-copy > strong', { hasText: 'Responder Vis' }),
      });
      await expect(responderRow).toHaveCount(1, { timeout: 10_000 });

      // Simulate tab hidden and dispatch visibilitychange
      await mobilePage.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => 'hidden',
        });
        Object.defineProperty(document, 'hidden', {
          configurable: true,
          get: () => true,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      });

      await expect(responderRow).toHaveAttribute('data-visibility', 'hidden', { timeout: 10_000 });

      // Restore visible and verify update
      await mobilePage.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => 'visible',
        });
        Object.defineProperty(document, 'hidden', {
          configurable: true,
          get: () => false,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      });

      await expect(responderRow).toHaveAttribute('data-visibility', 'visible', { timeout: 10_000 });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
});
