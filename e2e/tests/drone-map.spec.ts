import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { setGeo } from '../helpers/geo.js';

const M30T_ID = 'd0000001-0000-4000-8000-000000000001';
const M3TD_ID = 'd0000002-0000-4000-8000-000000000002';
const DOCK = { lat: 37.39935, lng: -121.90082 };
const HOVER_ALT_M = 60;
const cockpitURL = process.env.COCKPIT_URL ?? 'http://127.0.0.1:4100';

test('shows who is watching, then the footprint leaving, on desktop and pixel-7', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'The simulator cockpit is shared.');
  test.setTimeout(120_000);

  const { incidentId, inviteUrl } = await createSiteIncident(page);
  await page.getByRole('tab', { name: 'Drones' }).click();
  await attachDrone(page, 'M30T Alpha');
  await attachDrone(page, 'M3TD Bravo');
  await poseNadir(M30T_ID);
  await poseNadir(M3TD_ID);

  await expect(page.locator('[data-footprint-freshness="live"]')).toHaveCount(2, {
    timeout: 25_000,
  });
  await expect(
    page.getByRole('button', { name: `M30T Alpha, ${HOVER_ALT_M} m, heading 0 degrees` }),
  ).toBeVisible({ timeout: 40_000 });
  await expect(
    page.getByRole('button', { name: `M3TD Bravo, ${HOVER_ALT_M} m, heading 0 degrees` }),
  ).toBeVisible({ timeout: 40_000 });
  await page.addStyleTag({ content: '.drone-trail { display: none !important; }' });
  await expect(page.locator('.map-canvas')).toHaveScreenshot('two-drone-footprints-desktop.png', {
    animations: 'disabled',
    maxDiffPixelRatio: 0.02,
  });

  const pixel = await openIncidentOnPixel(browser, page, incidentId);
  try {
    await pixel.addStyleTag({ content: '.drone-trail { display: none !important; }' });
    await expect(pixel.locator('[data-footprint-freshness="live"]')).toHaveCount(2, {
      timeout: 20_000,
    });
    await expect(pixel.locator('.map-canvas')).toHaveScreenshot(
      'two-drone-footprints-pixel-7.png',
      {
        animations: 'disabled',
        maxDiffPixelRatio: 0.02,
      },
    );
  } finally {
    await pixel.context().close();
  }

  const participantContext = await browser.newContext({ ...devices['Desktop Chrome'] });
  await setGeo(participantContext, DOCK.lat, DOCK.lng);
  const participant = await participantContext.newPage();
  try {
    await participant.goto(inviteUrl);
    await participant.getByLabel('Your name').fill('Field Responder');
    await participant.getByRole('button', { name: 'Fire', exact: true }).click();
    await participant.getByRole('button', { name: 'Join incident' }).click();
    await participant.waitForURL(/\/i\/[^/]+$/);
    const coach = participant.getByRole('dialog', { name: 'Quick map guide' });
    await coach.waitFor({ timeout: 10_000 });
    await coach.getByRole('button', { name: 'Skip' }).click();
    await participant.getByRole('button', { name: 'Share location' }).click();
    await expect(participant.locator('.watching-chip')).toHaveText(
      'Drone 1 is watching your area',
      { timeout: 20_000 },
    );

    await sendCommand(M30T_ID, 'goto', {
      lat: DOCK.lat + 500 / 111_320,
      lng: DOCK.lng,
      altM: HOVER_ALT_M,
    });
    await expect(participant.locator('.watching-chip')).toHaveCount(0, { timeout: 25_000 });
  } finally {
    await participantContext.close();
  }
});

async function createSiteIncident(page: Page): Promise<{ incidentId: string; inviteUrl: string }> {
  await page.goto('/ops');
  await page
    .getByLabel('Operator passcode')
    .fill(process.env.E2E_OPERATOR_PASSCODE ?? 'e2e-operator-passcode');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Operator console' }).waitFor();
  await page.getByRole('button', { name: 'Start incident' }).first().click();
  await page.getByLabel('Incident title').fill('Drone map check');
  await page.getByLabel(/Reference site/).selectOption('chemical-site');
  await page
    .locator('.incident-create-card')
    .getByRole('button', { name: 'Start incident' })
    .click();
  await page.waitForURL(/\/ops\/incidents\/[^/]+$/);
  const incidentId = new URL(page.url()).pathname.split('/').at(-1);
  if (!incidentId) throw new Error('Incident id missing from the operator URL');

  await page.getByRole('button', { name: /^Invite( people)?$/ }).click();
  await page.locator('#invite-label').fill('Field');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const published = await page.locator('#invite-url').inputValue();
  const token = new URL(published).pathname.split('/').pop();
  const inviteUrl = new URL(
    `/j/${token}`,
    process.env.BASE_URL ?? 'http://127.0.0.1:4173',
  ).toString();
  await page.getByRole('button', { name: 'Close invites' }).click();
  return { incidentId, inviteUrl };
}

async function openIncidentOnPixel(
  browser: Browser,
  source: Page,
  incidentId: string,
): Promise<Page> {
  const stored = await source.evaluate(() => ({
    session: JSON.stringify(sessionStorage),
    local: JSON.stringify(localStorage),
  }));
  const context = await browser.newContext(devices['Pixel 7']);
  await context.addCookies(await source.context().cookies());
  const pixel = await context.newPage();
  await pixel.goto('/ops');
  await pixel.evaluate((value) => {
    for (const [key, item] of Object.entries(JSON.parse(value.session) as Record<string, string>)) {
      sessionStorage.setItem(key, item);
    }
    for (const [key, item] of Object.entries(JSON.parse(value.local) as Record<string, string>)) {
      localStorage.setItem(key, item);
    }
  }, stored);
  await pixel.goto(`/ops/incidents/${incidentId}`);
  await expect(pixel.locator('.incident-workspace')).toHaveAttribute(
    'data-connection-state',
    'connected',
    { timeout: 15_000 },
  );
  return pixel;
}

async function attachDrone(page: Page, name: string): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Attach drones' });
  if (await toggle.isVisible()) await toggle.click();
  const row = page.locator('.drone-inventory-row', { hasText: name });
  await row.getByRole('button', { name: 'Attach', exact: true }).click();
  await expect(page.locator('[data-drone-open]', { hasText: name })).toBeVisible({
    timeout: 15_000,
  });
}

async function poseNadir(droneId: string): Promise<void> {
  await sendCommand(droneId, 'takeoff', { altM: HOVER_ALT_M });
  await sendCommand(droneId, 'gimbal', { gimbalPitchDeg: -90, streamId: 'thermal' });
}

async function sendCommand(droneId: string, action: string, body: unknown): Promise<void> {
  const response = await fetch(`${cockpitURL}/api/drones/${droneId}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${action} ${droneId} failed: ${response.status}`);
}
