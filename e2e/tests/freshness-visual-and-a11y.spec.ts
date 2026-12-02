import AxeBuilder from '@axe-core/playwright';
import { devices, expect, test, type BrowserContext } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';
import { setNetwork } from '../helpers/network.js';

test.describe('freshness visual language, offline/online behavior, and accessibility', () => {
  test('matches visual snapshots for FreshnessBadge, map markers, and video overlays', async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Visual snapshot comparison runs on desktop-chrome baseline',
    );

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/__freshness-gallery');
    await expect(
      page.getByRole('heading', { name: 'Freshness Visual Language Gallery' }),
    ).toBeVisible();

    const badgeStates = ['live', 'delayed', 'stale', 'disconnected', 'unavailable'] as const;
    for (const state of badgeStates) {
      await expect(page.getByTestId(`gallery-badge-${state}`)).toHaveScreenshot(
        `badge-${state}.png`,
        { animations: 'disabled', maxDiffPixelRatio: 0.01 },
      );
    }

    for (const state of badgeStates) {
      await expect(page.getByTestId(`gallery-marker-${state}`)).toHaveScreenshot(
        `marker-${state}.png`,
        { animations: 'disabled', maxDiffPixelRatio: 0.01 },
      );
    }

    const videoStates = ['delayed', 'stale', 'disconnected'] as const;
    for (const state of videoStates) {
      await expect(page.getByTestId(`gallery-video-${state}`)).toHaveScreenshot(
        `video-overlay-${state}.png`,
        { animations: 'disabled', maxDiffPixelRatio: 0.01 },
      );
    }
  });

  test('participant view handles offline/online transitions within SLA and passes axe-core a11y', async ({
    browser,
  }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'desktop-chrome',
      'Runs on Chromium desktop-chrome with CDP offline emulation',
    );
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

      const participantContext = await browser.newContext(devices['Pixel 7']);
      contexts.push(participantContext);
      const participantPage = await participantContext.newPage();

      await participantPage.goto(inviteUrl);
      await participantPage.getByLabel('Your name').fill('Field Responder');
      await participantPage.getByRole('button', { name: 'Fire', exact: true }).click();
      await participantPage.getByRole('button', { name: 'On scene (phone)' }).click();
      await participantPage.getByRole('button', { name: 'Join incident' }).click();
      await participantPage.waitForURL(/\/i\/[^/]+$/);

      await participantPage
        .getByRole('dialog', { name: 'Quick map guide' })
        .getByRole('button', { name: 'Skip' })
        .click();
      const notNow = participantPage.getByRole('button', { name: 'Not now' });
      if (await notNow.isVisible()) {
        await notNow.click();
      }

      await expect(participantPage.locator('.incident-workspace')).toHaveAttribute(
        'data-connection-state',
        'connected',
        { timeout: 10_000 },
      );
      // ConnectionBanner is hidden when connection quality is good
      await expect(participantPage.locator('.connection-banner')).toHaveCount(0);

      // Open People tab so participant badges are also mounted and inspected
      await participantPage.getByRole('tab', { name: 'People' }).click();
      await expect(
        participantPage.locator('.freshness[data-freshness="live"]').first(),
      ).toBeVisible({
        timeout: 5_000,
      });

      // Accessibility audit with @axe-core/playwright on the participant view
      const axeResults = await new AxeBuilder({ page: participantPage }).analyze();
      const seriousOrCritical = axeResults.violations.filter(
        (violation) => violation.impact === 'serious' || violation.impact === 'critical',
      );
      expect(seriousOrCritical).toEqual([]);

      // Verify every badge on the view has an accessible full-sentence aria-label
      const badges = await participantPage.locator('.freshness').all();
      expect(badges.length).toBeGreaterThan(0);
      for (const badge of badges) {
        await expect(badge).toHaveAttribute('aria-label', /^Data freshness: .+\.$/);
      }

      // 2. Go offline -> red banner appears within 2s and no [data-freshness] is "live"
      await setNetwork(participantPage, 'offline');
      await expect(participantPage.locator('.connection-banner-offline')).toBeVisible({
        timeout: 2_000,
      });
      await expect(participantPage.locator('.connection-banner-offline')).toContainText(
        "You're offline — showing last known info",
        { timeout: 2_000 },
      );

      await expect
        .poll(
          async () => {
            const values = await participantPage
              .locator('[data-freshness]')
              .evaluateAll((elements) => elements.map((el) => el.getAttribute('data-freshness')));
            return {
              total: values.length,
              hasLive: values.includes('live'),
            };
          },
          { timeout: 2_000 },
        )
        .toEqual({ total: expect.any(Number), hasLive: false });

      const offlineBadges = await participantPage.locator('.freshness').all();
      expect(offlineBadges.length).toBeGreaterThan(0);
      for (const badge of offlineBadges) {
        await expect(badge).toHaveText(/Disconnected/);
      }

      // 3. Restore network -> banner disappears and badges return to Live within 5s
      await setNetwork(participantPage, 'good');
      await expect(participantPage.locator('.connection-banner')).toHaveCount(0, {
        timeout: 5_000,
      });
      await expect(
        participantPage.locator('.freshness[data-freshness="live"]').first(),
      ).toBeVisible({
        timeout: 5_000,
      });
    } finally {
      await Promise.all(contexts.map((context) => context.close()));
    }
  });
});
