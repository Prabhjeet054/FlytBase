import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createIncidentAsOperator } from '../helpers/incident.js';
import { setNetwork, type NetworkProfile } from '../helpers/network.js';

const incidentTitle = 'E2E operator incident';
const metricsPath = resolve('report/metrics.json');

interface JoinMeasurement {
  profile: NetworkProfile;
  durationMs: number;
  limitMs: number;
}

async function openParticipantPage(
  browser: Browser,
  inviteUrl: string,
  profile: NetworkProfile,
  unexpectedOpsRequests: string[],
): Promise<Page> {
  const context = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await context.newPage();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/ops/')) unexpectedOpsRequests.push(url.pathname);
  });
  expect(await context.cookies()).toHaveLength(0);
  await setNetwork(page, profile);
  return page;
}

async function joinThroughLink(
  page: Page,
  inviteUrl: string,
  name: string,
  organization: string,
): Promise<number> {
  const startedAt = performance.now();
  await page.goto(inviteUrl);
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Organisation name').fill(organization);
  await page.getByRole('button', { name: 'On scene (phone)' }).click();
  await page.getByRole('button', { name: 'Join incident' }).click();
  await expect(page.locator('.incident-workspace')).toBeVisible();
  await expect(page.locator('.map-canvas')).toBeVisible();
  await expect(page.locator('.mobile-status-bar').getByText(incidentTitle)).toBeVisible();
  return performance.now() - startedAt;
}

test('Pixel 7 join stays fast and supports denied location, reload, and radio code', async ({
  browser,
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'pixel-7', 'Join performance is measured on Pixel 7 only');

  const { inviteUrl, code } = await createIncidentAsOperator(page);
  const unexpectedOpsRequests: string[] = [];
  const measurements: JoinMeasurement[] = [];

  const slowPage = await openParticipantPage(browser, inviteUrl, 'slow3g', unexpectedOpsRequests);
  const joinResponsePromise = slowPage.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/join' && response.request().method() === 'POST',
  );
  const stateResponsePromise = slowPage.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/state'),
  );
  const slowDurationMs = await joinThroughLink(
    slowPage,
    inviteUrl,
    'Slow Network Responder',
    'Fire Brigade',
  );
  measurements.push({ profile: 'slow3g', durationMs: slowDurationMs, limitMs: 10_000 });

  const joinResponse = await joinResponsePromise;
  const joined = (await joinResponse.json()) as {
    participant: { id: string };
  };
  const firstStateResponse = await stateResponsePromise;
  const firstState = (await firstStateResponse.json()) as {
    participants: Array<{ id: string; displayName: string }>;
  };
  expect(
    firstState.participants.filter((participant) => participant.id === joined.participant.id),
  ).toHaveLength(1);

  const permissionSession = await slowPage.context().newCDPSession(slowPage);
  await permissionSession.send('Browser.setPermission', {
    permission: { name: 'geolocation' },
    setting: 'denied',
    origin: new URL(inviteUrl).origin,
  });
  await slowPage
    .getByRole('dialog', { name: 'Quick map guide' })
    .getByRole('button', { name: 'Skip' })
    .click();
  await slowPage.getByRole('button', { name: 'Share location' }).click();
  await expect(slowPage.getByRole('button', { name: 'I am here' })).toBeVisible();
  await expect(slowPage.locator('.map-canvas')).toBeVisible();

  const reloadedStatePromise = slowPage.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/state'),
  );
  await slowPage.reload();
  await expect(slowPage.locator('.map-canvas')).toBeVisible();
  await expect(slowPage.locator('.mobile-status-bar').getByText(incidentTitle)).toBeVisible();
  const reloadedStateResponse = await reloadedStatePromise;
  const reloadedState = (await reloadedStateResponse.json()) as {
    participants: Array<{ id: string; displayName: string }>;
  };
  expect(
    reloadedState.participants.filter((participant) => participant.id === joined.participant.id),
  ).toHaveLength(1);
  await slowPage.getByRole('tab', { name: 'People' }).click();
  await expect(
    slowPage.locator('.sheet-content .people-panel .person-row').filter({
      hasText: 'Slow Network Responder',
    }),
  ).toHaveCount(1);

  const goodPage = await openParticipantPage(browser, inviteUrl, 'good', unexpectedOpsRequests);
  const goodDurationMs = await joinThroughLink(
    goodPage,
    inviteUrl,
    'Good Network Responder',
    'Police',
  );
  measurements.push({ profile: 'good', durationMs: goodDurationMs, limitMs: 3_000 });

  const codePage = await openParticipantPage(browser, inviteUrl, 'good', unexpectedOpsRequests);
  await codePage.goto(new URL('/code', inviteUrl).toString());
  await codePage.getByLabel('6-character join code').fill(code);
  await codePage.getByLabel('Your name').fill('Radio Code Responder');
  await codePage.getByRole('button', { name: 'On scene (phone)' }).click();
  await codePage.getByRole('button', { name: 'Join incident' }).click();
  await expect(codePage.locator('.map-canvas')).toBeVisible();
  await expect(codePage.locator('.mobile-status-bar').getByText(incidentTitle)).toBeVisible();

  await mkdir(dirname(metricsPath), { recursive: true });
  let existingMetrics: Record<string, unknown> = {};
  try {
    const raw = await readFile(metricsPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      existingMetrics = parsed as Record<string, unknown>;
    }
  } catch {
    existingMetrics = {};
  }
  await writeFile(
    metricsPath,
    `${JSON.stringify(
      {
        ...existingMetrics,
        generatedAt: new Date().toISOString(),
        project: testInfo.project.name,
        measurements: measurements.map((measurement) => ({
          profile: measurement.profile,
          durationMs: Math.round(measurement.durationMs),
          limitMs: measurement.limitMs,
        })),
      },
      null,
      2,
    )}\n`,
  );

  for (const measurement of measurements) {
    expect(
      measurement.durationMs,
      `${measurement.profile} join took ${Math.round(measurement.durationMs)}ms`,
    ).toBeLessThan(measurement.limitMs);
  }
  expect(unexpectedOpsRequests).toEqual([]);

  await permissionSession.detach();
  await slowPage.context().close();
  await goodPage.context().close();
  await codePage.context().close();
});
