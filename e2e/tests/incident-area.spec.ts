import { expect, test, type Page } from '@playwright/test';
import {
  SERVER_URL,
  SITE_CENTRE,
  centreMap,
  clickMapAt,
  createScene,
  dismissCoach,
  joinScene,
  offsetM,
  sourceProperties,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

const TETHER_ID = 'd0000003-0000-4000-8000-000000000003';
const cockpitURL = process.env.COCKPIT_URL ?? 'http://127.0.0.1:4100';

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

async function api(path: string, token: string, body: unknown) {
  const response = await fetch(`${SERVER_URL}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  expect(response.ok, text).toBe(true);
  return JSON.parse(text) as { annotation: { id: string } };
}

async function setArea(
  token: string,
  incidentId: string,
  halfM: number,
  supersedesId?: string,
): Promise<string> {
  const { annotation } = await api(`/api/incidents/${incidentId}/annotations`, token, {
    kind: 'polygon',
    category: 'incident_area',
    label: 'Incident area',
    geometry: { type: 'Polygon', coordinates: [square(SITE_CENTRE, halfM)] },
    ...(supersedesId ? { supersedesId } : {}),
  });
  return annotation.id;
}

async function mapReady(page: Page) {
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(page);
}

test('three incident area updates: three versions in history, only the latest is active', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Area history' });
  try {
    const field = await joinScene(browser, scene, { name: 'Area Watcher', org: 'Fire', device: 'desktop-chrome' });
    await mapReady(scene.owner);
    await mapReady(field.page);
    const v1 = await setArea(scene.ownerToken, scene.incidentId, 40);
    const v2 = await setArea(scene.ownerToken, scene.incidentId, 50, v1);
    const v3 = await setArea(scene.ownerToken, scene.incidentId, 60, v2);

    await expect
      .poll(async () => (await sourceProperties(field.page, 'incident-area')).map((area) => area.annotationId), {
        timeout: 15_000,
      })
      .toEqual([v3]);

    await centreMap(scene.owner, SITE_CENTRE, 17);
    const history = scene.owner.locator('[data-version-history] li');
    await clickMapAt(scene.owner, offsetM(SITE_CENTRE, 50, -50));
    await expect(scene.owner.locator(`[data-annotation-card="${v3}"]`)).toBeVisible();
    await expect(history).toHaveCount(3);
    await expect(history).toHaveText([/^v1 · \d\d:\d\d$/, /^v2 · \d\d:\d\d$/, /^v3 · \d\d:\d\d · current$/]);
    await expect(scene.owner.locator('[data-area-growth]')).toHaveText(/^area grew \d+% in \d+ min$/);
  } finally {
    await scene.close();
  }
});

test('a hotspot outside the area suggests an update to command only', async ({ browser }) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Hotspot suggestion' });
  try {
    const field = await joinScene(browser, scene, { name: 'Hose Crew', org: 'Fire', device: 'desktop-chrome' });
    await mapReady(scene.owner);
    await mapReady(field.page);
    const area = await setArea(scene.ownerToken, scene.incidentId, 30);
    const attach = await fetch(
      `${SERVER_URL}/api/incidents/${scene.incidentId}/drones/${TETHER_ID}/attach`,
      { method: 'POST', headers: { authorization: `Bearer ${scene.ownerToken}` } },
    );
    expect(attach.ok).toBe(true);

    const hotspot = offsetM(SITE_CENTRE, 80, 80);
    const sent = await fetch(`${cockpitURL}/api/drones/${TETHER_ID}/detection`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ streamId: 'rgb', label: 'hotspot', confidence: 0.93, ...hotspot }),
    });
    expect(sent.ok).toBe(true);

    const card = scene.owner.locator('[data-hotspot-suggestion]');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText('Tether T1 West sees heat outside the current area — update incident area?');
    await field.page.waitForTimeout(2_000);
    await expect(field.page.locator('[data-hotspot-suggestion]')).toHaveCount(0);

    await card.getByRole('button', { name: 'Update area' }).click();
    await expect(card).toBeHidden({ timeout: 10_000 });
    await expect
      .poll(async () => (await sourceProperties(field.page, 'incident-area')).map((item) => item.version), {
        timeout: 15_000,
      })
      .toEqual([2]);
    expect(area).toBeTruthy();
  } finally {
    await scene.close();
  }
});

test('the staging helper checks wind and plume; a new joiner can navigate to the staging point', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Staging' });
  try {
    await setArea(scene.ownerToken, scene.incidentId, 40);
    await api(`/api/incidents/${scene.incidentId}/wind`, scene.ownerToken, { speedMps: 6, fromDeg: 270 });
    await mapReady(scene.owner);
    await expect
      .poll(async () => (await sourceProperties(scene.owner, 'wind')).map((item) => item.label), {
        timeout: 15_000,
      })
      .toEqual([expect.stringMatching(/^Wind 6 m\/s from W · set by hand \d+ s ago$/)]);
    expect(await sourceProperties(scene.owner, 'plume')).toHaveLength(1);

    // Upwind (west) of the incident, outside the plume.
    const stagingSpot = offsetM(SITE_CENTRE, 0, -220);
    await centreMap(scene.owner, stagingSpot, 17);
    await scene.owner.getByRole('button', { name: 'Add to the map' }).click();
    await scene.owner.locator('[data-draw-tool="point"]').click();
    await clickMapAt(scene.owner, stagingSpot);
    const form = scene.owner.getByRole('form', { name: 'Describe the annotation' });
    await form.locator('[data-category="staging"]').click();
    const check = form.locator('[data-staging-check]');
    await expect(check.locator('[data-check="upwind"]')).toHaveAttribute('data-ok', 'true');
    await expect(check.locator('[data-check="plume"]')).toHaveAttribute('data-ok', 'true');
    await expect(check.locator('[data-check="edge"]')).toContainText(/\d+ m from the incident area edge/);
    await form.locator('#annotation-label').fill('Ambulance staging');
    await form.getByRole('button', { name: 'Save to map' }).click();
    await expect(form).toBeHidden();

    const arrivalSpot = offsetM(SITE_CENTRE, -300, -400);
    const crew = await joinScene(browser, scene, {
      name: 'Arriving Crew',
      org: 'Paramedics',
      geo: arrivalSpot,
      shareLocation: true,
    });
    await expect(crew.page.locator('[data-sharing-mode="gps"]')).toBeVisible();
    await crew.page.waitForTimeout(3_000);
    await crew.page.getByRole('button', { name: 'Staging point' }).first().click();
    const navigate = crew.page.locator('[data-staging-navigate]').first();
    await expect(navigate).toHaveText(/^\d+ m · [NESW]{1,2} \(\d+°\) in a straight line$/, {
      timeout: 15_000,
    });
    const bearing = Number(/\((\d+)°\)/.exec(await navigate.innerText())![1]);
    const rad = (deg: number) => (deg * Math.PI) / 180;
    const y = Math.sin(rad(stagingSpot.lng - arrivalSpot.lng)) * Math.cos(rad(stagingSpot.lat));
    const x =
      Math.cos(rad(arrivalSpot.lat)) * Math.sin(rad(stagingSpot.lat)) -
      Math.sin(rad(arrivalSpot.lat)) * Math.cos(rad(stagingSpot.lat)) * Math.cos(rad(stagingSpot.lng - arrivalSpot.lng));
    const expected = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    expect(Math.abs(bearing - expected)).toBeLessThanOrEqual(2);
    await expect(crew.page.getByRole('link', { name: 'Open in Maps' }).first()).toHaveAttribute(
      'href',
      /^geo:37\.\d+,-121\.\d+/,
    );
  } finally {
    await scene.close();
  }
});
