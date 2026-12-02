import { expect, test, type Page } from '@playwright/test';
import { moveAlong, setGeo, type GeoPoint } from '../helpers/geo.js';
import { setNetwork } from '../helpers/network.js';
import {
  SITE_CENTRE,
  createScene,
  dismissCoach,
  distanceM,
  joinScene,
  offsetM,
  personOnMap,
  positionSamples,
  setPageVisibility,
  wait,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

function straightPath(start: GeoPoint, northM: number, eastM: number): GeoPoint[] {
  return [start, offsetM(start, northM, 0), offsetM(start, northM, eastM)];
}

async function trailOnMap(page: Page, participantId: string) {
  return page.evaluate((id) => {
    type Feature = {
      geometry: { coordinates: Array<[number, number]> };
      properties: Record<string, unknown>;
    };
    const canvas = document.querySelector('.incident-map-canvas') as
      | (HTMLElement & { map?: { querySourceFeatures: (source: string) => Feature[] } })
      | null;
    const features = (canvas?.map?.querySourceFeatures('people-trails') ?? []).filter(
      (feature) => feature.properties.participantId === id,
    );
    return {
      // Tiled GeoJSON drops collinear vertices, so the stored count is read from properties.
      points: Math.max(0, ...features.map((feature) => Number(feature.properties.points ?? 0))),
      line: features.flatMap((feature) =>
        feature.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
      ),
    };
  }, participantId);
}

/** Shortest distance from a point to a polyline, on a local flat projection. */
function distanceToLine(point: GeoPoint, line: GeoPoint[]): number {
  const metresPerDegLat = 111_320;
  const metresPerDegLng = 111_320 * Math.cos((point.lat * Math.PI) / 180);
  const xy = (p: GeoPoint) => ({
    x: (p.lng - point.lng) * metresPerDegLng,
    y: (p.lat - point.lat) * metresPerDegLat,
  });
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < line.length; index += 1) {
    const a = xy(line[index]!);
    const b = xy(line[Math.min(index + 1, line.length - 1)]!);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy;
    const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / lengthSq));
    best = Math.min(best, Math.hypot(a.x + t * dx, a.y + t * dy));
  }
  return best;
}

test('walking 500 m moves the marker on another page at least every 5 s and ends within 10 m', async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const scene = await createScene(browser, { title: 'Walk 500 m' });
  try {
    const start = offsetM(SITE_CENTRE, -120, -150);
    const walker = await joinScene(browser, scene, {
      name: 'Walker',
      org: 'Fire',
      geo: start,
      shareLocation: true,
    });
    await expect(walker.page.locator('[data-sharing-mode="gps"]')).toBeVisible();
    await expect.poll(() => personOnMap(scene.owner, walker.participantId), { timeout: 15_000 }).not.toBeNull();

    const path = straightPath(start, 300, 200);
    const changes: number[] = [];
    let last: { lat: number; lng: number } | null = null;
    let walking = true;
    const sampler = (async () => {
      while (walking) {
        const person = await personOnMap(scene.owner, walker.participantId);
        if (person && (!last || person.lat !== last.lat || person.lng !== last.lng)) {
          changes.push(Date.now());
          last = { lat: person.lat, lng: person.lng };
        }
        await wait(250);
      }
    })();
    const walkStartedAt = Date.now();
    await moveAlong(walker.context, path, 1.5);
    const walkEndedAt = Date.now();
    await wait(5_000);
    walking = false;
    await sampler;

    const during = changes.filter((at) => at >= walkStartedAt + 3_000 && at <= walkEndedAt);
    const gaps = during.slice(1).map((at, index) => at - during[index]!);
    expect(during.length).toBeGreaterThan(50);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(5_500);

    const final = await personOnMap(scene.owner, walker.participantId);
    expect(final).not.toBeNull();
    expect(distanceM(final!, path[path.length - 1]!)).toBeLessThan(10);
  } finally {
    await scene.close();
  }
});

test('standing still for 60 s sends about 4 positions, not 20', async ({ browser }) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Standing still' });
  try {
    const spot = offsetM(SITE_CENTRE, -60, -40);
    const still = await joinScene(browser, scene, {
      name: 'Still Medic',
      org: 'Paramedics',
      geo: spot,
      shareLocation: true,
    });
    await expect(still.page.locator('[data-sharing-mode="gps"]')).toBeVisible();
    await wait(3_000);
    const windowStart = Date.now();
    await wait(60_000);
    const windowEnd = Date.now();
    const samples = positionSamples(scene.incidentId, still.participantId).filter(
      (sample) => sample.receivedAt >= windowStart && sample.receivedAt < windowEnd,
    );
    expect(samples.length).toBeGreaterThanOrEqual(3);
    expect(samples.length).toBeLessThanOrEqual(6);
  } finally {
    await scene.close();
  }
});

test('two minutes offline while walking sends only the latest point plus a thinned track', async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const scene = await createScene(browser, { title: 'Offline walk' });
  try {
    const start = offsetM(SITE_CENTRE, -150, -150);
    const walker = await joinScene(browser, scene, {
      name: 'Offline Walker',
      org: 'Police',
      geo: start,
      shareLocation: true,
    });
    await expect(walker.page.locator('[data-sharing-mode="gps"]')).toBeVisible();
    await expect.poll(() => personOnMap(scene.owner, walker.participantId), { timeout: 15_000 }).not.toBeNull();

    // 1.5 m/s for 150 s = 225 m. Offline from 15 s to 135 s.
    const path = straightPath(start, 225, 0);
    const walk = moveAlong(walker.context, path, 1.5);
    await wait(15_000);
    const offlineAt = Date.now();
    await setNetwork(walker.page, 'offline');
    await wait(60_000);
    const midOffline = offsetM(start, ((Date.now() - offlineAt) / 1_000 + 15) * 1.5, 0);
    await wait(60_000);
    await setNetwork(walker.page, 'good');
    await walk;
    await wait(10_000);

    const queued = positionSamples(scene.incidentId, walker.participantId).filter(
      (sample) => sample.queued,
    );
    // Latest point plus one per 20 s over two minutes: about 7, never one per 3 s (40).
    expect(queued.length).toBeGreaterThanOrEqual(5);
    expect(queued.length).toBeLessThanOrEqual(9);
    const queuedTimes = queued.map((sample) => sample.capturedAt).sort((a, b) => a - b);
    const queuedGaps = queuedTimes.slice(1, -1).map((at, index) => at - queuedTimes[index]!);
    expect(Math.min(...queuedGaps)).toBeGreaterThanOrEqual(19_000);

    const online = positionSamples(scene.incidentId, walker.participantId).filter(
      (sample) => !sample.queued,
    );
    await expect
      .poll(async () => (await trailOnMap(scene.owner, walker.participantId)).points, {
        timeout: 15_000,
      })
      .toBeGreaterThanOrEqual(queued.length + Math.min(4, online.length));
    const trail = await trailOnMap(scene.owner, walker.participantId);
    expect(distanceToLine(midOffline, trail.line)).toBeLessThan(25);
  } finally {
    await scene.close();
  }
});

test('remote participants stay off the map; "I am here" shows a manual marker', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Remote and manual' });
  try {
    const remote = await joinScene(browser, scene, {
      name: 'HQ Desk',
      org: 'Utility',
      role: 'remote',
      device: 'desktop-chrome',
      geo: SITE_CENTRE,
    });
    await expect(remote.page.getByText('Remote — Command post').first()).toBeVisible();
    await expect(scene.owner.getByText('Remote — Command post')).toBeVisible();

    const field = await joinScene(browser, scene, {
      name: 'Manual Placer',
      org: 'Fire',
      device: 'desktop-chrome',
    });
    const map = field.page.locator('.incident-map-canvas');
    await expect(map).toHaveAttribute('data-map-ready', 'true', { timeout: 30_000 });
    await dismissCoach(field.page);
    const box = await map.boundingBox();
    if (!box) throw new Error('Map has no size');
    await field.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, {
      button: 'right',
    });
    await field.page.getByRole('menuitem', { name: 'I am here' }).click();
    await expect(field.page.locator('[data-sharing-mode="manual"]')).toBeVisible();

    await expect
      .poll(async () => (await personOnMap(scene.owner, field.participantId))?.manual, {
        timeout: 15_000,
      })
      .toBe(1);
    const marker = await personOnMap(scene.owner, field.participantId);
    expect(String(marker?.label)).toMatch(/Manual Placer · set by hand \d+ s ago/);
    expect(await personOnMap(scene.owner, remote.participantId)).toBeNull();
  } finally {
    await scene.close();
  }
});

test('a hidden page reports hidden; becoming visible sends a fresh fix within 2 s', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Visibility' });
  try {
    const spot = offsetM(SITE_CENTRE, -40, 30);
    const phone = await joinScene(browser, scene, {
      name: 'Pocket Phone',
      org: 'Police',
      geo: spot,
      shareLocation: true,
    });
    await expect(phone.page.locator('[data-sharing-mode="gps"]')).toBeVisible();
    await wait(2_000);

    await setPageVisibility(phone.page, 'hidden');
    const row = scene.owner
      .locator('.roster-person-row')
      .filter({ has: scene.owner.locator('.roster-person-copy > strong', { hasText: 'Pocket Phone' }) });
    await expect(row).toHaveAttribute('data-visibility', 'hidden', { timeout: 10_000 });

    await setGeo(phone.context, spot.lat + 0.00001, spot.lng);
    const visibleAt = Date.now();
    await setPageVisibility(phone.page, 'visible');
    await wait(2_500);
    const fresh = positionSamples(scene.incidentId, phone.participantId).filter(
      (sample) => sample.receivedAt >= visibleAt && sample.receivedAt <= visibleAt + 2_000,
    );
    expect(fresh.length).toBeGreaterThanOrEqual(1);
    await expect(row).toHaveAttribute('data-visibility', 'visible', { timeout: 10_000 });
  } finally {
    await scene.close();
  }
});
