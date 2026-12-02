import { expect, test, type Page } from '@playwright/test';
import {
  SERVER_URL,
  SITE_CENTRE,
  TANK_3,
  centreMap,
  clickMapAt,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
  sourceProperties,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

async function mapReady(page: Page) {
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(page);
}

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
  return fetch(`${SERVER_URL}/api/incidents/${incidentId}/annotations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

test('a field responder drops a hazard pin that everyone sees with its callsign and author', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Hazard pin' });
  try {
    const field = await joinScene(browser, scene, {
      name: 'Pin Dropper',
      org: 'Fire',
      device: 'desktop-chrome',
    });
    await mapReady(field.page);
    await mapReady(scene.owner);
    const spot = offsetM(SITE_CENTRE, -30, -40);
    await centreMap(field.page, spot, 18);

    await field.page.getByRole('button', { name: 'Add to the map' }).click();
    await field.page.locator('[data-draw-tool="point"]').click();
    await clickMapAt(field.page, spot);

    const form = field.page.getByRole('form', { name: 'Describe the annotation' });
    await expect(form).toBeVisible();
    // Field responders cannot draw boundaries that direct others.
    await expect(form.locator('[data-category="no_go"]')).toHaveCount(0);
    await form.locator('[data-category="hazard"]').click();
    await form.locator('#annotation-label').fill('Gas leak');
    await form.getByRole('button', { name: 'Save to map' }).click();
    await expect(form).toBeHidden();

    await expect
      .poll(async () => (await sourceProperties(scene.owner, 'pins')).map((pin) => pin.label), {
        timeout: 15_000,
      })
      .toContain('H-1 · Gas leak');

    await centreMap(scene.owner, spot, 18);
    await clickMapAt(scene.owner, spot);
    const card = scene.owner.locator('[data-annotation-card]');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Gas leak');
    await expect(card.locator('[data-annotation-author]')).toContainText('Pin Dropper');
    await expect(card.locator('[data-annotation-age]')).toHaveText(/^set \d+ s ago$/);
  } finally {
    await scene.close();
  }
});

test('only command may create no-go zones: the API answers 403 to a field responder', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const scene = await createScene(browser, { title: 'No-go permissions' });
  try {
    const field = await joinScene(browser, scene, { name: 'Field Hand', org: 'Police' });
    const zone = {
      kind: 'polygon',
      category: 'no_go',
      label: 'No entry — collapse risk',
      geometry: { type: 'Polygon', coordinates: [square(SITE_CENTRE, 20)] },
    };
    const refused = await postAnnotation(field.token, scene.incidentId, zone);
    expect(refused.status).toBe(403);
    expect((await refused.json()).message).toMatch(/owners and commanders/);

    const accepted = await postAnnotation(scene.ownerToken, scene.incidentId, zone);
    expect(accepted.status).toBe(201);
    expect((await accepted.json()).annotation).toMatchObject({ callsign: 'Z-1', category: 'no_go' });

    const created = incidentEvents(scene.incidentId).filter(
      (event) => event.type === 'annotation.created',
    );
    expect(created).toHaveLength(1);
  } finally {
    await scene.close();
  }
});

test('the owner draws a no-go area with Terra Draw and it reaches the field map', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Draw no-go' });
  try {
    const field = await joinScene(browser, scene, { name: 'Field Viewer', org: 'Fire', device: 'desktop-chrome' });
    await mapReady(scene.owner);
    await mapReady(field.page);
    const centre = offsetM(SITE_CENTRE, 40, 60);
    await centreMap(scene.owner, centre, 18);

    await scene.owner.getByRole('button', { name: 'Add to the map' }).click();
    await scene.owner.locator('[data-draw-tool="polygon"]').click();
    const corners = [
      offsetM(centre, 15, -15),
      offsetM(centre, 15, 15),
      offsetM(centre, -15, 15),
      offsetM(centre, -15, -15),
    ];
    for (const corner of corners) {
      await clickMapAt(scene.owner, corner);
      await scene.owner.waitForTimeout(250);
    }
    await clickMapAt(scene.owner, corners[0]!);

    const form = scene.owner.getByRole('form', { name: 'Describe the annotation' });
    await expect(form).toBeVisible();
    await form.locator('[data-category="no_go"]').click();
    await form.locator('#annotation-label').fill('No entry — toxic smoke');
    await form.getByRole('button', { name: 'Save to map' }).click();
    await expect(form).toBeHidden();

    await expect
      .poll(
        async () =>
          (await sourceProperties(field.page, 'zones')).map(
            (zone) => `${zone.category}|${zone.callsign}`,
          ),
        { timeout: 15_000 },
      )
      .toContain('no_go|Z-1');
  } finally {
    await scene.close();
  }
});

test('areas that cross themselves or have under 3 points are rejected', async ({ browser }) => {
  test.setTimeout(60_000);
  const scene = await createScene(browser, { title: 'Bad geometry' });
  try {
    const a = offsetM(SITE_CENTRE, 0, 0);
    const b = offsetM(SITE_CENTRE, 20, 20);
    const c = offsetM(SITE_CENTRE, 0, 20);
    const d = offsetM(SITE_CENTRE, 20, 0);
    const bowTie = [a, b, c, d, a].map((point) => [point.lng, point.lat]);
    const crossing = await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'polygon',
      category: 'hazard',
      label: 'Bow tie',
      geometry: { type: 'Polygon', coordinates: [bowTie] },
    });
    expect(crossing.status).toBe(400);
    expect((await crossing.json()).message).toBe('An area cannot cross itself.');

    const flat = [a, b, b, a].map((point) => [point.lng, point.lat]);
    const tooFew = await postAnnotation(scene.ownerToken, scene.incidentId, {
      kind: 'polygon',
      category: 'hazard',
      label: 'Flat',
      geometry: { type: 'Polygon', coordinates: [flat] },
    });
    expect(tooFew.status).toBe(400);
    expect((await tooFew.json()).message).toBe('An area needs at least 3 points.');
  } finally {
    await scene.close();
  }
});

test('picking Tank 3 marks the structure itself, with a reference to the site feature', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Structure pick' });
  try {
    await mapReady(scene.owner);
    await centreMap(scene.owner, TANK_3, 19);
    await scene.owner.getByRole('button', { name: 'Add to the map' }).click();
    await scene.owner.locator('[data-draw-tool="feature"]').click();
    await clickMapAt(scene.owner, TANK_3);

    const form = scene.owner.getByRole('form', { name: 'Describe the annotation' });
    await expect(form).toBeVisible();
    await expect(form.getByRole('heading', { name: 'Mark Tank 3' })).toBeVisible();
    await form.locator('#annotation-label').fill('at risk of failure');
    await form.getByRole('button', { name: 'Save to map' }).click();
    await expect(form).toBeHidden();

    await expect
      .poll(
        () =>
          incidentEvents(scene.incidentId)
            .filter((event) => event.type === 'annotation.created')
            .map((event) => `${event.payload.structureRef}|${event.payload.category}|${event.payload.label}`),
        { timeout: 10_000 },
      )
      .toContain('Tank 3|structure|Tank 3 at risk of failure');
  } finally {
    await scene.close();
  }
});
