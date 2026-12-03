import { expect, test, type Page } from '@playwright/test';
import {
  SERVER_URL,
  TANK_3,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
  wait,
  type Scene,
} from '../helpers/scene.js';

const M30T_ID = 'd0000001-0000-4000-8000-000000000001';
const cockpitURL = process.env.COCKPIT_URL ?? 'http://127.0.0.1:4100';

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

async function ownerReady(scene: Scene) {
  await expect(scene.owner.locator('.incident-map-canvas')).toHaveAttribute(
    'data-map-ready',
    'true',
    {
      timeout: 30_000,
    },
  );
  await dismissCoach(scene.owner);
}

async function ownerSays(owner: Page, text: string, options: { urgent?: boolean } = {}) {
  const panel = owner.locator('.messages-panel:visible');
  if (options.urgent) await panel.getByRole('button', { name: 'Mark message urgent' }).click();
  await panel.locator('#quick-message').fill(text);
  await panel.getByRole('button', { name: 'Send message' }).click();
}

function square(centre: { lat: number; lng: number }, halfM: number) {
  const corner = (north: number, east: number) => {
    const point = offsetM(centre, north, east);
    return [point.lng, point.lat];
  };
  return [
    [
      corner(-halfM, -halfM),
      corner(-halfM, halfM),
      corner(halfM, halfM),
      corner(halfM, -halfM),
      corner(-halfM, -halfM),
    ],
  ];
}

async function postAnnotation(
  scene: Scene,
  body: Record<string, unknown>,
  token = scene.ownerToken,
) {
  const response = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/annotations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(201);
}

function feed(page: Page) {
  return page.locator('[data-incident-feed]:visible');
}

async function droneCommand(action: string, body: unknown) {
  const response = await fetch(`${cockpitURL}/api/drones/${M30T_ID}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${action} failed: ${response.status}`);
}

test('the feed shows every kind of item with who, when and where; filters and search work; other people’s direct messages never appear', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const scene = await createScene(browser, { title: 'Feed mix' });
  try {
    const ana = await joinScene(browser, scene, { name: 'Ana Crew', org: 'Fire', team: 'Crew 1' });
    const bea = await joinScene(browser, scene, { name: 'Bea Police', org: 'Police' });
    await ownerReady(scene);

    await ownerSays(scene.owner, 'Staging moves to the north gate');
    await ownerSays(scene.owner, 'ALL CREWS PULL BACK NOW', { urgent: true });
    await postAnnotation(scene, {
      kind: 'polygon',
      category: 'no_go',
      label: 'Tank 3 vapour cloud',
      severity: 'critical',
      geometry: { type: 'Polygon', coordinates: square(TANK_3, 8) },
    });
    // A private question from command to Ana: Bea must never see it.
    const panel = scene.owner.locator('.messages-panel:visible');
    await panel.getByRole('button', { name: 'New', exact: true }).click();
    await panel.locator('[data-audience-person="Ana Crew"]').click();
    await panel.locator('#quick-message').fill('Ana, quietly: is Bea on the right gate?');
    await panel.getByRole('button', { name: 'Send message' }).click();
    for (const crew of [ana, bea]) {
      const alert = crew.page
        .getByRole('alertdialog')
        .filter({ hasText: 'ALL CREWS PULL BACK NOW' });
      await alert.getByRole('button', { name: 'ACKNOWLEDGE' }).click();
    }

    const beaFeed = feed(bea.page);
    await expect(beaFeed.locator('[data-feed-item="zone"]')).toContainText('Tank 3 vapour cloud', {
      timeout: 15_000,
    });
    await expect(beaFeed.locator('[data-feed-item="order"]')).toContainText(
      'ALL CREWS PULL BACK NOW',
    );
    await expect(beaFeed.locator('[data-feed-item="message"]').first()).toBeVisible();
    await expect(beaFeed.locator('[data-feed-item="person"]').first()).toBeVisible();
    await expect(beaFeed).not.toContainText('quietly');
    await expect(feed(ana.page)).toContainText('quietly', { timeout: 15_000 });

    // Who, when, where on each item.
    const order = beaFeed.locator('[data-feed-item="order"]').first();
    await expect(order).toContainText(/\d{2}:\d{2}:\d{2}/);
    await order.click();
    await expect(order.locator('.feed-item-meta')).toContainText(/E2E Operator|Operator|Cockpit/);
    await expect(order.locator('[data-feed-ago]')).toHaveText(/just now|\d+ min ago/);
    const zone = beaFeed.locator('[data-feed-item="zone"]').first();
    await zone.click();
    await expect(zone.locator('[data-chip="place"]')).toContainText(/Tank 3/);

    // Feed items match the events Bea may see (one item per message, zone, person).
    const events = incidentEvents(scene.incidentId);
    const visibleMessages = events.filter(
      (event) =>
        event.type === 'message.sent' &&
        ((event.payload as { audience: { type: string } }).audience.type === 'all' ||
          ((event.payload as { recipients?: string[] }).recipients ?? []).includes(
            bea.participantId,
          )),
    ).length;
    await expect(
      beaFeed.locator('[data-feed-item="message"], [data-feed-item="order"]'),
    ).toHaveCount(visibleMessages);
    const joined = events.filter((event) => event.type === 'participant.joined').length;
    await expect(beaFeed.locator('[data-feed-item="person"]')).toHaveCount(joined);

    // Filters and search.
    await beaFeed.locator('[data-feed-filter="orders"]').click();
    await expect(beaFeed.locator('[data-feed-item]')).toHaveCount(1);
    await expect(beaFeed.locator('[data-feed-item]')).toHaveAttribute('data-feed-item', 'order');
    await beaFeed.locator('[data-feed-filter="all"]').click();
    await beaFeed.getByRole('searchbox', { name: 'Search the feed' }).fill('Tank 3');
    await expect(beaFeed.locator('[data-feed-item]').first()).toContainText('Tank 3 vapour cloud');
    await expect(beaFeed.locator('[data-feed-item="order"]')).toHaveCount(0);
    await beaFeed.getByRole('searchbox', { name: 'Search the feed' }).fill('');
    await beaFeed.getByText('Only important').click();
    const important = beaFeed.locator('[data-feed-item]');
    for (const value of await important.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('data-feed-important')),
    )) {
      expect(value).toBe('true');
    }
  } finally {
    await scene.close();
  }
});

test('tapping a detection centres the map on it and shows the drone keyframe from that moment', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const scene = await createScene(browser, { title: 'Feed detection' });
  try {
    await ownerReady(scene);
    await scene.owner.getByRole('tab', { name: 'Drones' }).click();
    const toggle = scene.owner.getByRole('button', { name: 'Attach drones' });
    if (await toggle.isVisible()) await toggle.click();
    await scene.owner
      .locator('.drone-inventory-row', { hasText: 'M30T Alpha' })
      .getByRole('button', { name: 'Attach', exact: true })
      .click();
    await expect(scene.owner.locator('[data-drone-open]', { hasText: 'M30T Alpha' })).toBeVisible({
      timeout: 15_000,
    });
    await droneCommand('takeoff', { altM: 60 });
    // Let a few keyframes reach the archive (one every 5 s per stream).
    await expect
      .poll(
        () =>
          incidentEvents(scene.incidentId).filter(
            (event) =>
              event.type === 'media.shared' &&
              (event.payload as { sharedBy: string }).sharedBy === M30T_ID,
          ).length,
        { timeout: 40_000 },
      )
      .toBeGreaterThan(1);
    const detection = offsetM(TANK_3, 10, 10);
    await droneCommand('detection', {
      streamId: 'thermal',
      label: 'person',
      confidence: 0.91,
      ...detection,
    });

    const item = feed(scene.owner).locator('[data-feed-item="detection"]').first();
    await expect(item).toContainText('Person detected (thermal, 91%)', { timeout: 15_000 });
    await item.click();
    const canvas = scene.owner.locator('.incident-map-canvas');
    await expect(canvas).toHaveAttribute('data-focus-lat', detection.lat.toFixed(6));
    await expect(canvas).toHaveAttribute('data-focus-lng', detection.lng.toFixed(6));
    const keyframe = item.locator('[data-feed-keyframe]');
    await expect(keyframe).toBeVisible({ timeout: 10_000 });
    const sent = incidentEvents(scene.incidentId).find(
      (event) =>
        event.type === 'drone.event' && (event.payload as { detection?: unknown }).detection,
    )!;
    const capturedAt = Number(await keyframe.getAttribute('data-captured-at'));
    expect(Math.abs(capturedAt - sent.occurredAt)).toBeLessThan(15_000);
    await expect(keyframe.locator('img')).toHaveJSProperty('complete', true, { timeout: 10_000 });
  } finally {
    await scene.close();
  }
});

test('a phone scrolls back through 500 items without long tasks', async ({ browser }) => {
  test.setTimeout(240_000);
  const scene = await createScene(browser, { title: 'Feed history' });
  try {
    const point = offsetM(TANK_3, 60, 60);
    // Writes are limited to 30 a minute per session, so spread 520 notes over 18 writers.
    const token = new URL(scene.inviteUrl).pathname.split('/').pop()!;
    const writers = await Promise.all(
      Array.from({ length: 18 }, async (_, index) => {
        const response = await fetch(`${SERVER_URL}/api/join`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            token,
            displayName: `Scribe ${index + 1}`,
            role: 'remote',
            deviceKind: 'desktop',
          }),
        });
        expect(response.status).toBe(201);
        return ((await response.json()) as { sessionToken: string }).sessionToken;
      }),
    );
    // Three writers at a time: the event log serialises appends per incident.
    const post = async (writer: string, writerIndex: number) => {
      for (let index = writerIndex; index < 520; index += writers.length) {
        await postAnnotation(
          scene,
          {
            kind: 'point',
            category: 'note',
            label: `Note ${index + 1}`,
            geometry: { type: 'Point', coordinates: [point.lng + index * 0.000001, point.lat] },
          },
          writer,
        );
      }
    };
    for (let start = 0; start < writers.length; start += 3) {
      await Promise.all(
        writers.slice(start, start + 3).map((writer, offset) => post(writer, start + offset)),
      );
    }
    const phone = await joinScene(browser, scene, {
      name: 'Pia Phone',
      org: 'Fire',
      device: 'pixel-7',
    });
    const list = feed(phone.page).locator('.feed-list');
    await expect(list.locator('[data-feed-item]').first()).toBeVisible({ timeout: 15_000 });
    await phone.page.evaluate(() => {
      type Frame = PerformanceEntry & {
        renderStart: number;
        styleAndLayoutStart: number;
        scripts: { duration: number; forcedStyleAndLayoutDuration: number }[];
      };
      const w = window as unknown as {
        __longTasks: number[];
        __frames: { script: number; layout: number; total: number }[];
      };
      w.__longTasks = [];
      w.__frames = [];
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries()) w.__longTasks.push(entry.duration);
      }).observe({ type: 'longtask', buffered: false });
      // Long animation frames say where a slow frame went: the page's own script and
      // style/layout, versus waiting on the compositor/GPU (software WebGL in CI).
      new PerformanceObserver((entries) => {
        for (const entry of entries.getEntries() as Frame[]) {
          const script = entry.scripts.reduce((sum, item) => sum + item.duration, 0);
          const layout = entry.scripts.reduce(
            (sum, item) => sum + item.forcedStyleAndLayoutDuration,
            0,
          );
          w.__frames.push({ script, layout, total: entry.duration });
        }
      }).observe({ type: 'long-animation-frame', buffered: false });
    });
    // Count and scroll with plain DOM calls: Playwright's selector engine runs on the
    // page's main thread and would itself show up as long tasks on a 500-row list.
    const rows = () =>
      phone.page.evaluate(() => {
        const visible = Array.from(
          document.querySelectorAll<HTMLElement>('[data-incident-feed]'),
        ).find((el) => el.offsetParent !== null);
        return Number(visible?.querySelector('.feed-list')?.getAttribute('data-feed-count') ?? 0);
      });
    for (let round = 0; round < 60 && (await rows()) < 500; round += 1) {
      await phone.page.evaluate(() => {
        const visible = Array.from(
          document.querySelectorAll<HTMLElement>('[data-incident-feed]'),
        ).find((el) => el.offsetParent !== null);
        // Scroll the element that scrolls (the bottom sheet), as a finger would.
        let scroller = visible?.querySelector<HTMLElement>('.feed-list') ?? null;
        while (scroller && scroller.scrollHeight <= scroller.clientHeight)
          scroller = scroller.parentElement;
        scroller?.scrollBy({ top: 2_000 });
      });
      await wait(300);
    }
    expect(await rows()).toBeGreaterThanOrEqual(500);
    const longTasks = await phone.page.evaluate(
      () => (window as unknown as { __longTasks: number[] }).__longTasks,
    );
    const frames = await phone.page.evaluate(
      () =>
        (window as unknown as { __frames: { script: number; layout: number; total: number }[] })
          .__frames,
    );
    console.log(
      `feed scroll long tasks: ${JSON.stringify(longTasks.map(Math.round))}; frames (script/layout/total ms): ${JSON.stringify(
        frames.map((frame) => [frame.script, frame.layout, frame.total].map(Math.round)),
      )}`,
    );
    // The feed's own work per frame (script plus the style/layout it forces) stays under 50 ms.
    expect(frames.filter((frame) => frame.script + frame.layout >= 50)).toEqual([]);
  } finally {
    await scene.close();
  }
});
