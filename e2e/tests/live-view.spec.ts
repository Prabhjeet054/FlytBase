import { devices, expect, test, type Page } from '@playwright/test';
import { setGeo } from '../helpers/geo.js';

const M30T_ID = 'd0000001-0000-4000-8000-000000000001';
const M3TD_ID = 'd0000002-0000-4000-8000-000000000002';
const DOCK = { lat: 37.39935, lng: -121.90082 };
const BUILDING_B = { lat: 37.39982, lng: -121.90043 };
const HOVER_ALT_M = 60;
const cockpitURL = process.env.COCKPIT_URL ?? 'http://127.0.0.1:4100';

test.describe.configure({ mode: 'serial' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'The simulator cockpit is shared.');
});

test('freezes the live view within 5 seconds', async ({ page }) => {
  test.setTimeout(120_000);
  await resetStreams(M30T_ID);
  await createSiteIncident(page, 'Live view freeze');
  await page.getByRole('tab', { name: 'Drones' }).click();
  await attachDrone(page, 'M30T Alpha');
  await poseNadir(M30T_ID);
  await page.locator('[data-drone-open]', { hasText: 'M30T Alpha' }).click();

  const frame = page.locator('[data-video-drone-id] .video-frame-container');
  await expect(frame).toHaveAttribute('data-freshness', 'live', { timeout: 30_000 });

  const freezeAt = Date.now();
  await sendCommand(M30T_ID, 'freeze', { streamId: 'thermal' });
  await sendCommand(M30T_ID, 'freeze', { streamId: 'rgb' });
  await expect(frame).toHaveAttribute('data-freshness', 'stale', { timeout: 5_000 });
  expect(Date.now() - freezeAt).toBeLessThanOrEqual(5_000);
  await expect(frame).toContainText('FROZEN');
  await expect(frame).toHaveClass(/video-frame-stale/);
  await expect(frame.locator('.video-frame-stripes')).toBeVisible();
  await page.addStyleTag({ content: '.video-frame-media { visibility: hidden !important; }' });
  await expect(frame).toHaveScreenshot('frozen-live-view.png', {
    animations: 'disabled',
    maxDiffPixelRatio: 0.02,
  });
});

test('warns viewers and people under the footprint when the battery drains', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await resetStreams(M30T_ID);
  await sendCommand(M30T_ID, 'recharge', {});
  await sendCommand(M3TD_ID, 'recharge', {});
  const { inviteUrl } = await createSiteIncident(page, 'Battery leave');
  await page.getByRole('tab', { name: 'Drones' }).click();
  await attachDrone(page, 'M30T Alpha');
  await attachDrone(page, 'M3TD Bravo');
  await poseNadir(M30T_ID);
  await expect(
    page.getByRole('button', { name: `M30T Alpha, ${HOVER_ALT_M} m, heading 0 degrees` }),
  ).toBeVisible({ timeout: 40_000 });
  await page.locator('[data-drone-open]', { hasText: 'M30T Alpha' }).click();

  const participantContext = await browser.newContext({ ...devices['Desktop Chrome'] });
  await setGeo(participantContext, DOCK.lat, DOCK.lng);
  const participant = await participantContext.newPage();
  try {
    await joinIncident(participant, inviteUrl, 'Field Responder');
    await participant.getByRole('button', { name: 'Share location' }).click();
    await expect(participant.locator('.watching-chip')).toHaveText(
      'Drone 1 is watching your area',
      { timeout: 20_000 },
    );

    await sendCommand(M30T_ID, 'drain-battery', { ratePctPerSec: 40 });
    await expect(page.locator('.drone-leaving-banner')).toContainText(/returns to dock in ~\d+/, {
      timeout: 20_000,
    });
    await expect(participant.locator('.drone-leaving-banner')).toContainText(
      /returns to dock in ~\d+/,
    );
    await expect(page.locator('.drone-leaving-banner')).toContainText(/has left — last view/, {
      timeout: 45_000,
    });
    await expect(page.locator('.drone-leaving-banner')).toContainText(
      /Drone 2 can cover this area/,
    );
    await expect(participant.locator('.drone-leaving-banner')).toContainText(
      /has left — last view/,
    );
    await expect(participant.locator('.drone-leaving-banner')).toContainText(
      /Drone 2 can cover this area/,
    );
  } finally {
    await sendCommand(M30T_ID, 'recharge', {}).catch(() => undefined);
    await participantContext.close();
  }
});

test('sends a roof detection pin to the Paramedics group', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { inviteUrl } = await createSiteIncident(page, 'Roof detection');
  await page.getByRole('tab', { name: 'Drones' }).click();
  await attachDrone(page, 'M30T Alpha');

  const medicContext = await browser.newContext({ ...devices['Desktop Chrome'] });
  const medic = await medicContext.newPage();
  try {
    await joinIncident(medic, inviteUrl, 'Pat Medic', 'Paramedics');
    await sendCommand(M30T_ID, 'detection', {
      streamId: 'thermal',
      label: 'person',
      confidence: 0.92,
      lat: BUILDING_B.lat,
      lng: BUILDING_B.lng,
    });

    const pin = page.getByRole('button', {
      name: 'Person (thermal, 92%) — roof of Building B',
    });
    await expect(pin).toBeVisible({ timeout: 15_000 });
    await pin.click();
    await page.getByRole('button', { name: 'Send to Paramedics' }).click();

    // It arrives in the Paramedics organisation's conversation, and only there.
    await medic.locator('.messages-panel:visible [data-conversation="group:org:Paramedics"]').click();
    const received = medic.locator('.messages-panel:visible .message-row', { hasText: 'roof of Building B' });
    await expect(received).toBeVisible({ timeout: 15_000 });
    await received.getByRole('button', { name: 'Open location pin' }).click();
    const marker = medic.locator('[data-ground-pick]');
    await expect(marker).toBeVisible();
    const lat = Number(await marker.getAttribute('data-lat'));
    const lng = Number(await marker.getAttribute('data-lng'));
    expect(Math.abs(lat - BUILDING_B.lat)).toBeLessThan(0.00005);
    expect(Math.abs(lng - BUILDING_B.lng)).toBeLessThan(0.00005);
  } finally {
    await medicContext.close();
  }
});

test('shares a snapshot into the feed and the event log', async ({ page }) => {
  test.setTimeout(120_000);
  await resetStreams(M30T_ID);
  await createSiteIncident(page, 'Snapshot share');
  await page.getByRole('tab', { name: 'Drones' }).click();
  await attachDrone(page, 'M30T Alpha');
  await poseNadir(M30T_ID);
  await page.locator('[data-drone-open]', { hasText: 'M30T Alpha' }).click();

  const frame = page.locator('[data-video-drone-id] .video-frame-container');
  await expect(frame).toHaveAttribute('data-freshness', 'live', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Thermal', exact: true }).click();
  await expect(page.locator('[data-live-stream]')).toHaveAttribute('data-live-stream', 'thermal');
  await expect(frame).toHaveAttribute('data-freshness', 'live');
  await page.locator('.live-view-stage').click();
  await page.getByRole('button', { name: 'Share this view' }).click();
  await expect(page.getByText('Shared this view into the incident feed.')).toBeVisible({
    timeout: 15_000,
  });

  const feed = page.locator('[data-feed-snapshot]', { hasText: /Drone 1 thermal/ });
  await expect(feed).toBeVisible();
  await expect(feed).toContainText(/Drone 1 thermal/);

  await page.getByRole('link', { name: 'Review' }).click();
  const logged = page.locator('[data-event-type="media.shared"]', { hasText: 'Drone 1 thermal' });
  await expect(logged).toBeVisible({ timeout: 15_000 });
  await expect(logged).toContainText('"kind":"snapshot"');
  await expect(logged).toContainText('"altM"');
  await expect(logged).toContainText('"streamKind":"thermal"');
});

async function resetStreams(droneId: string): Promise<void> {
  await sendCommand(droneId, 'resume', { streamId: 'rgb' });
  await sendCommand(droneId, 'resume', { streamId: 'thermal' });
  for (const streamId of ['rgb', 'thermal']) {
    await sendCommand(droneId, 'encode', {
      streamId,
      width: 160,
      height: 90,
      jpegQuality: 0.35,
    });
  }
}

async function joinIncident(
  page: Page,
  inviteUrl: string,
  name: string,
  team?: string,
): Promise<void> {
  await page.goto(inviteUrl);
  await page.getByLabel('Your name').fill(name);
  if (team === 'Paramedics') {
    // Paramedics are their own organisation; "Send to Paramedics" targets it.
    const chip = page.getByRole('button', { name: 'Paramedics', exact: true });
    if (await chip.count()) await chip.click();
    else await page.locator('#responder-organization').fill('Paramedics');
  } else {
    if (team) await page.getByLabel('Team / Crew (optional)').fill(team);
    await page.getByRole('button', { name: 'Fire', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Join incident' }).click();
  await page.waitForURL(/\/i\/[^/]+$/);
  const coach = page.getByRole('dialog', { name: 'Quick map guide' });
  await coach.waitFor({ timeout: 10_000 });
  await coach.getByRole('button', { name: 'Skip' }).click();
}

async function createSiteIncident(
  page: Page,
  title: string,
): Promise<{ incidentId: string; inviteUrl: string }> {
  await page.goto('/ops');
  await page
    .getByLabel('Operator passcode')
    .fill(process.env.E2E_OPERATOR_PASSCODE ?? 'e2e-operator-passcode');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Operator console' }).waitFor();
  await page.getByRole('button', { name: 'Start incident' }).first().click();
  await page.getByLabel('Incident title').fill(title);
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
