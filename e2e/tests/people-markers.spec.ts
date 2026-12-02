import { expect, test, type Page } from '@playwright/test';
import {
  SITE_CENTRE,
  createScene,
  distanceM,
  joinScene,
  offsetM,
  personOnMap,
  wait,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

const FIRE_RED = '#ef4444';
const POLICE_BLUE = '#3b82f6';
const PARAMEDIC_GREEN = '#22c55e';

async function mapReady(page: Page) {
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
}

async function setZoom(page: Page, zoom: number, centre: { lat: number; lng: number }) {
  await page.evaluate(
    ({ zoom, centre }) => {
      const canvas = document.querySelector('.incident-map-canvas') as
        | (HTMLElement & { map?: { jumpTo: (options: unknown) => void } })
        | null;
      canvas?.map?.jumpTo({ zoom, center: [centre.lng, centre.lat] });
    },
    { zoom, centre },
  );
}

async function teamClusters(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('.incident-map-canvas') as
      | (HTMLElement & {
          map?: {
            querySourceFeatures: (source: string) => Array<{ properties: Record<string, unknown> }>;
          };
        })
      | null;
    return (canvas?.map?.querySourceFeatures('people-clusters') ?? []).map(
      (feature) => feature.properties,
    );
  });
}

async function tapPerson(page: Page, position: { lat: number; lng: number }) {
  const canvas = page.locator('.incident-map-canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Map has no size');
  const point = await page.evaluate((target) => {
    const element = document.querySelector('.incident-map-canvas') as
      | (HTMLElement & { map?: { project: (lngLat: [number, number]) => { x: number; y: number } } })
      | null;
    return element?.map?.project([target.lng, target.lat]) ?? null;
  }, position);
  if (!point) throw new Error('Could not project the person onto the map');
  await page.mouse.click(box.x + point.x, box.y + point.y);
}

test('three organisations show three markers with the right colours and initials', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Three orgs' });
  try {
    const people = await Promise.all([
      joinScene(browser, scene, {
        name: 'Ravi Kumar',
        org: 'Fire',
        geo: offsetM(SITE_CENTRE, -50, -40),
        shareLocation: true,
      }),
      joinScene(browser, scene, {
        name: 'Ana Silva',
        org: 'Police',
        geo: offsetM(SITE_CENTRE, -60, 10),
        shareLocation: true,
      }),
      joinScene(browser, scene, {
        name: 'Mo Patel',
        org: 'Paramedics',
        geo: offsetM(SITE_CENTRE, -70, 50),
        shareLocation: true,
      }),
    ]);
    await mapReady(scene.owner);
    const expected = [
      { joined: people[0], color: FIRE_RED, code: 'RK' },
      { joined: people[1], color: POLICE_BLUE, code: 'AS' },
      { joined: people[2], color: PARAMEDIC_GREEN, code: 'MP' },
    ];
    for (const { joined, color, code } of expected) {
      await expect
        .poll(async () => {
          const marker = await personOnMap(scene.owner, joined.participantId);
          return marker ? `${marker.color} ${marker.code}` : null;
        }, { timeout: 20_000 })
        .toBe(`${color} ${code}`);
    }
  } finally {
    await scene.close();
  }
});

test('a silent phone goes delayed, then stale with an age tag, then disconnected with last seen', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Silent phone' });
  try {
    const quiet = await joinScene(browser, scene, {
      name: 'Quiet Crew',
      org: 'Fire',
      geo: offsetM(SITE_CENTRE, -40, -20),
      shareLocation: true,
    });
    await mapReady(scene.owner);
    await expect
      .poll(async () => (await personOnMap(scene.owner, quiet.participantId))?.freshness, {
        timeout: 20_000,
      })
      .toBe('live');

    // Stop geolocation updates but keep the socket open.
    await quiet.page.getByRole('button', { name: 'Stop sharing' }).click();
    const stoppedAt = Date.now();

    await wait(stoppedAt + 12_000 - Date.now());
    const afterTwelve = await personOnMap(scene.owner, quiet.participantId);
    expect(afterTwelve?.freshness).toBe('delayed');

    await wait(stoppedAt + 32_000 - Date.now());
    await expect
      .poll(async () => (await personOnMap(scene.owner, quiet.participantId))?.freshness, {
        timeout: 5_000,
      })
      .toBe('stale');
    const stale = await personOnMap(scene.owner, quiet.participantId);
    expect(String(stale?.tag)).toMatch(/^\d+ s$/);

    await quiet.context.close();
    await expect
      .poll(async () => (await personOnMap(scene.owner, quiet.participantId))?.freshness, {
        timeout: 40_000,
      })
      .toBe('disconnected');
    const gone = await personOnMap(scene.owner, quiet.participantId);
    expect(String(gone?.tag)).toMatch(/^last seen \d\d:\d\d here$/);
  } finally {
    await scene.close();
  }
});

test('at zoom 14 a team collapses into "Crew 1 · 2" with a warning dot when one member is stale', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Team cluster' });
  try {
    const first = await joinScene(browser, scene, {
      name: 'Crew Lead',
      org: 'Fire',
      team: 'Crew 1',
      geo: offsetM(SITE_CENTRE, -40, -30),
      shareLocation: true,
    });
    const second = await joinScene(browser, scene, {
      name: 'Crew Hand',
      org: 'Fire',
      team: 'Crew 1',
      geo: offsetM(SITE_CENTRE, -45, -20),
      shareLocation: true,
    });
    await mapReady(scene.owner);
    await expect.poll(() => personOnMap(scene.owner, first.participantId), { timeout: 20_000 }).not.toBeNull();
    await expect.poll(() => personOnMap(scene.owner, second.participantId), { timeout: 20_000 }).not.toBeNull();

    await second.page.getByRole('button', { name: 'Stop sharing' }).click();
    await wait(33_000);

    await setZoom(scene.owner, 14, SITE_CENTRE);
    await expect
      .poll(async () => (await teamClusters(scene.owner)).map((cluster) => `${cluster.label}|${cluster.warning}`), {
        timeout: 10_000,
      })
      .toContain('Crew 1 · 2|1');
    expect(await personOnMap(scene.owner, first.participantId)).toBeNull();

    await setZoom(scene.owner, 17, SITE_CENTRE);
    await expect.poll(() => personOnMap(scene.owner, first.participantId), { timeout: 10_000 }).not.toBeNull();
  } finally {
    await scene.close();
  }
});

test('tapping a marker shows distance and bearing from the viewer', async ({ browser }) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Person card' });
  try {
    const viewerSpot = offsetM(SITE_CENTRE, -60, -60);
    const targetSpot = offsetM(SITE_CENTRE, -10, 0);
    const viewer = await joinScene(browser, scene, {
      name: 'Viewer Medic',
      org: 'Paramedics',
      device: 'desktop-chrome',
      geo: viewerSpot,
      shareLocation: true,
    });
    const target = await joinScene(browser, scene, {
      name: 'Target Officer',
      org: 'Police',
      geo: targetSpot,
      shareLocation: true,
    });
    await mapReady(viewer.page);
    await expect.poll(() => personOnMap(viewer.page, target.participantId), { timeout: 20_000 }).not.toBeNull();
    await expect.poll(() => personOnMap(viewer.page, viewer.participantId), { timeout: 20_000 }).not.toBeNull();
    await setZoom(viewer.page, 17, targetSpot);
    await wait(800);

    await tapPerson(viewer.page, targetSpot);
    const card = viewer.page.locator(`[data-person-card="${target.participantId}"]`);
    await expect(card).toBeVisible();
    await expect(card).toContainText('Target Officer');
    await expect(card).toContainText('Police');

    const text = (await card.locator('[data-distance-bearing]').innerText()).trim();
    const match = /^(\d+) m · [NESW]{1,2} \((\d+)°\)$/.exec(text);
    expect(match, text).not.toBeNull();
    const expectedDistance = distanceM(viewerSpot, targetSpot);
    expect(Math.abs(Number(match![1]) - expectedDistance)).toBeLessThanOrEqual(3);
    const rad = (deg: number) => (deg * Math.PI) / 180;
    const y = Math.sin(rad(targetSpot.lng - viewerSpot.lng)) * Math.cos(rad(targetSpot.lat));
    const x =
      Math.cos(rad(viewerSpot.lat)) * Math.sin(rad(targetSpot.lat)) -
      Math.sin(rad(viewerSpot.lat)) * Math.cos(rad(targetSpot.lat)) * Math.cos(rad(targetSpot.lng - viewerSpot.lng));
    const expectedBearing = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    expect(Math.abs(Number(match![2]) - expectedBearing)).toBeLessThanOrEqual(2);
  } finally {
    await scene.close();
  }
});
