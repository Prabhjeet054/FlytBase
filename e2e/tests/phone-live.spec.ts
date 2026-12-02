import { expect, test, type Page } from '@playwright/test';
import { setNetwork } from '../helpers/network.js';
import {
  BUILDING_C,
  clickMapAt,
  centreMap,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene with a fake camera in Chromium.');
});

const DOORWAY = offsetM(BUILDING_C, -3, 0);
/** The video threshold for a current frame, plus a second for rendering. */
const FRAME_AGE_LIMIT_MS = 2_500;

async function setup(browser: Parameters<typeof createScene>[0], title: string) {
  const scene = await createScene(browser, { title });
  const phone = await joinScene(browser, scene, {
    name: 'Ravi Firefighter',
    org: 'Fire',
    team: 'Engine 2',
    device: 'pixel-7',
    geo: DOORWAY,
    shareLocation: true,
  });
  await expect(scene.owner.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(scene.owner);
  return { scene, phone };
}

async function goLive(page: Page) {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('button', { name: 'Go live' }).click();
  await expect(page.locator('[data-live-sender="on"]')).toBeVisible({ timeout: 20_000 });
}

async function viewerFps(owner: Page): Promise<number> {
  const badge = owner.locator('[data-live-fps]');
  if (!(await badge.count())) return 0;
  return Number(await badge.getAttribute('data-live-fps'));
}

async function openViewer(owner: Page) {
  const card = owner.locator('[data-live-share]').first();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText(/LIVE from Ravi Firefighter \((In|\d+ m from) Building C\)/);
  await card.click();
  const viewer = owner.getByRole('dialog', { name: 'Live view from Ravi Firefighter' });
  await expect(viewer).toHaveAttribute('data-live-viewer', 'live');
  return viewer;
}

test('a phone goes live: frames reach command with a Live badge, fewer frames on EDGE, keyframes saved', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const { scene, phone } = await setup(browser, 'Phone live');
  try {
    await goLive(phone.page);
    const viewer = await openViewer(scene.owner);
    const frame = viewer.locator('.video-frame-container');
    await expect(frame).toHaveAttribute('data-freshness', 'live', { timeout: 15_000 });
    await expect.poll(() => viewerFps(scene.owner), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);

    await setNetwork(phone.page, 'edge');
    await expect(phone.page.locator('[data-live-tier]')).not.toHaveAttribute('data-live-tier', 'good', {
      timeout: 30_000,
    });
    await expect.poll(() => viewerFps(scene.owner), { timeout: 30_000 }).toBeLessThanOrEqual(1);
    // Truthful: whenever the badge says live, the last frame really is recent.
    for (let check = 0; check < 6; check += 1) {
      const state = await frame.getAttribute('data-freshness');
      const age = await viewer.locator('[data-frame-received]').evaluate((element) => {
        const received = Number(element.getAttribute('data-frame-received'));
        return received ? Date.now() - received : null;
      });
      expect(['live', 'delayed', 'stale']).toContain(state);
      if (age !== null && state === 'live') expect(age).toBeLessThan(FRAME_AGE_LIMIT_MS);
      await scene.owner.waitForTimeout(1_000);
    }

    const keyframes = incidentEvents(scene.incidentId).filter(
      (event) =>
        event.type === 'media.shared' &&
        (event.payload as { sharedBy: string }).sharedBy === phone.participantId &&
        (event.payload as { media: { kind: string } }).media.kind === 'snapshot',
    );
    expect(keyframes.length).toBeGreaterThanOrEqual(2);
    const [started] = incidentEvents(scene.incidentId).filter((event) => event.type === 'live_share.started');
    expect(started!.payload).toMatchObject({ participantId: phone.participantId, source: 'phone' });
  } finally {
    await scene.close();
  }
});

test('closing the phone tab ends the live view within 5 s and leaves no clean still', async ({ browser }) => {
  test.setTimeout(120_000);
  const { scene, phone } = await setup(browser, 'Phone live closed');
  try {
    await goLive(phone.page);
    const viewer = await openViewer(scene.owner);
    await expect.poll(() => viewerFps(scene.owner), { timeout: 20_000 }).toBeGreaterThan(0);

    await phone.page.close();
    const closedAt = Date.now();
    await expect(viewer).toHaveAttribute('data-live-viewer', 'ended', { timeout: 5_000 });
    expect(Date.now() - closedAt).toBeLessThan(5_000);
    await expect(viewer.locator('[data-live-ended]')).toContainText('Live view ended');
    await expect(viewer.locator('.video-frame-container')).toHaveAttribute('data-freshness', 'disconnected');
    await expect(viewer.locator('canvas, img')).toHaveCount(0);
    await expect
      .poll(() =>
        incidentEvents(scene.incidentId)
          .filter((event) => event.type === 'live_share.stopped')
          .map((event) => (event.payload as { reason?: string }).reason),
      )
      .toEqual(['disconnected']);
  } finally {
    await scene.close();
  }
});

test('"Can you show me?" reaches the responder, who accepts, and the stream starts', async ({ browser }) => {
  test.setTimeout(120_000);
  const { scene, phone } = await setup(browser, 'Phone live request');
  try {
    await centreMap(scene.owner, DOORWAY, 18);
    await expect
      .poll(async () => {
        await clickMapAt(scene.owner, DOORWAY);
        return scene.owner.getByRole('button', { name: 'Can you show me?' }).isVisible();
      }, { timeout: 30_000 })
      .toBe(true);
    await scene.owner.getByRole('button', { name: 'Can you show me?' }).click();

    const prompt = phone.page.getByRole('alertdialog', { name: 'Live view request' });
    await expect(prompt).toBeVisible({ timeout: 10_000 });
    await expect(prompt).toContainText('asks: can you show me?');
    await prompt.getByRole('button', { name: 'Accept — go live' }).click();
    await expect(phone.page.locator('[data-live-sender="on"]')).toBeVisible({ timeout: 20_000 });

    await openViewer(scene.owner);
    await expect.poll(() => viewerFps(scene.owner), { timeout: 20_000 }).toBeGreaterThan(0);
    const events = incidentEvents(scene.incidentId);
    const requested = events.find((event) => event.type === 'live_share.requested');
    const started = events.find((event) => event.type === 'live_share.started');
    expect(started!.payload).toMatchObject({
      requestId: (requested!.payload as { requestId: string }).requestId,
    });
  } finally {
    await scene.close();
  }
});
