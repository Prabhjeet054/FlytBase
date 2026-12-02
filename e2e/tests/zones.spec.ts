import { expect, test, type Page } from '@playwright/test';
import {
  SERVER_URL,
  SITE_CENTRE,
  annotationStatusesAt,
  centreMap,
  clickMapAt,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

function square(centre: { lat: number; lng: number }, halfM: number): number[][] {
  const corners = [
    offsetM(centre, halfM, -halfM),
    offsetM(centre, halfM, halfM),
    offsetM(centre, -halfM, halfM),
    offsetM(centre, -halfM, -halfM),
  ];
  const ring = corners.map((corner) => [corner.lng, corner.lat]);
  return [...ring, ring[0]!];
}

async function postAnnotation(token: string, incidentId: string, body: unknown) {
  const response = await fetch(`${SERVER_URL}/api/incidents/${incidentId}/annotations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()) as { annotation: { id: string; callsign: string; createdAt: number } };
}

async function mapReady(page: Page) {
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(page);
}

const ZONE_CENTRE = offsetM(SITE_CENTRE, 60, 80);

test('a new no-go zone reaches everyone, each taps Seen, and command sees 3/3 with times', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Zone receipts' });
  try {
    const people = await Promise.all(
      ['Ana Field', 'Ben Field', 'Cleo Field'].map((name, index) =>
        joinScene(browser, scene, {
          name,
          org: ['Fire', 'Police', 'Paramedics'][index]!,
          device: 'desktop-chrome',
        }),
      ),
    );
    await mapReady(scene.owner);
    const { annotation } = await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'polygon',
      category: 'no_go',
      label: 'No entry — collapse risk',
      geometry: { type: 'Polygon', coordinates: [square(ZONE_CENTRE, 20)] },
    });
    expect(annotation.callsign).toBe('Z-1');

    for (const person of people) {
      const banner = person.page.locator(`[data-zone-banner="${annotation.id}"]`);
      await expect(banner).toBeVisible({ timeout: 15_000 });
      await expect(banner).toContainText('New no-go zone Z-1');
      await banner.getByRole('button', { name: 'Seen' }).click();
      await expect(banner).toBeHidden();
    }

    await centreMap(scene.owner, ZONE_CENTRE, 18);
    await clickMapAt(scene.owner, ZONE_CENTRE);
    const receipts = scene.owner.locator('[data-annotation-card] .receipt-list');
    await expect(receipts).toHaveAttribute('data-receipts', '3/3', { timeout: 15_000 });
    await expect(receipts.locator('li time')).toHaveText([
      /^\d\d:\d\d$/,
      /^\d\d:\d\d$/,
      /^\d\d:\d\d$/,
    ]);
  } finally {
    await scene.close();
  }
});

test('expanding Z-1 makes a new version; participants see old vs new; the old edge is hidden', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Zone expanded' });
  try {
    const field = await joinScene(browser, scene, {
      name: 'Dev Field',
      org: 'Fire',
      device: 'desktop-chrome',
    });
    await mapReady(field.page);
    const first = await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'polygon',
      category: 'no_go',
      label: 'No entry — toxic smoke',
      geometry: { type: 'Polygon', coordinates: [square(ZONE_CENTRE, 20)] },
    });
    const firstBanner = field.page.locator(`[data-zone-banner="${first.annotation.id}"]`);
    await expect(firstBanner).toBeVisible({ timeout: 15_000 });
    await firstBanner.getByRole('button', { name: 'Seen' }).click();

    const second = await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'polygon',
      category: 'no_go',
      label: 'No entry — toxic smoke',
      supersedesId: first.annotation.id,
      geometry: { type: 'Polygon', coordinates: [square(ZONE_CENTRE, 45)] },
    });
    expect(second.annotation.callsign).toBe('Z-1');

    const banner = field.page.locator(`[data-zone-banner="${second.annotation.id}"]`);
    await expect(banner).toBeVisible({ timeout: 15_000 });
    await expect(banner).toContainText(/No-go zone Z-1 EXPANDED at \d\d:\d\d — old boundary no longer applies/);
    await expect(banner.locator('.zone-mini-old')).toHaveCount(1);
    await expect(banner.locator('.zone-mini-new')).toHaveCount(1);
    await banner.getByRole('button', { name: 'Seen' }).click();

    const updated = incidentEvents(scene.incidentId).filter((event) => event.type === 'annotation.updated');
    expect(updated).toHaveLength(1);
    expect(updated[0]!.payload).toMatchObject({ supersedesId: first.annotation.id, version: 2 });
    const statuses = await annotationStatusesAt(scene.incidentId, scene.ownerToken);
    expect(statuses[first.annotation.id]).toBe('superseded');
    expect(statuses[second.annotation.id]).toBe('active');

    // The previous boundary is hidden until asked for.
    const visibility = await field.page.evaluate(() => {
      const canvas = document.querySelector('.incident-map-canvas') as
        | (HTMLElement & { map?: { getLayoutProperty: (layer: string, name: string) => unknown } })
        | null;
      return canvas?.map?.getLayoutProperty('previous-zone-line', 'visibility') ?? null;
    });
    expect(visibility).toBe('none');
  } finally {
    await scene.close();
  }
});

test('a no-go line: standing on the forbidden side shows "You are past the line"', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'No-go line' });
  try {
    const west = offsetM(SITE_CENTRE, 0, -200);
    const east = offsetM(SITE_CENTRE, 0, 200);
    // Drawn west → east, so the left (forbidden) side is north.
    await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'line',
      category: 'no_go',
      label: 'Nobody past this line',
      forbiddenSide: 'left',
      geometry: {
        type: 'LineString',
        coordinates: [
          [west.lng, west.lat],
          [east.lng, east.lat],
        ],
      },
    });
    const north = await joinScene(browser, scene, {
      name: 'North Walker',
      org: 'Fire',
      geo: offsetM(SITE_CENTRE, 60, 0),
      shareLocation: true,
    });
    const south = await joinScene(browser, scene, {
      name: 'South Walker',
      org: 'Police',
      geo: offsetM(SITE_CENTRE, -60, 0),
      shareLocation: true,
    });
    await expect(north.page.locator('[data-no-go-status]').first()).toHaveText(
      'You are past the line Z-1',
      { timeout: 20_000 },
    );
    await expect(south.page.locator('[data-sharing-mode="gps"]')).toBeVisible();
    await south.page.waitForTimeout(4_000);
    await expect(south.page.locator('[data-no-go-status]')).toHaveCount(0);
  } finally {
    await scene.close();
  }
});

test('review before the change shows the old boundary as active', async ({ browser }) => {
  test.setTimeout(90_000);
  const scene = await createScene(browser, { title: 'Zone review' });
  try {
    const first = await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'polygon',
      category: 'no_go',
      label: 'No entry',
      geometry: { type: 'Polygon', coordinates: [square(ZONE_CENTRE, 20)] },
    });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const second = await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'polygon',
      category: 'no_go',
      label: 'No entry',
      supersedesId: first.annotation.id,
      geometry: { type: 'Polygon', coordinates: [square(ZONE_CENTRE, 40)] },
    });
    const changeRecordedAt = incidentEvents(scene.incidentId).find(
      (event) => event.type === 'annotation.updated',
    )!.recordedAt;

    const before = await annotationStatusesAt(scene.incidentId, scene.ownerToken, changeRecordedAt - 1);
    expect(before[first.annotation.id]).toBe('active');
    expect(before[second.annotation.id]).toBeUndefined();

    const after = await annotationStatusesAt(scene.incidentId, scene.ownerToken);
    expect(after[first.annotation.id]).toBe('superseded');
    expect(after[second.annotation.id]).toBe('active');
  } finally {
    await scene.close();
  }
});
