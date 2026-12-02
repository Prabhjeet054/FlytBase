import { expect, test, type Page } from '@playwright/test';
import { moveAlong } from '../helpers/geo.js';
import {
  SERVER_URL,
  centreMap,
  clickMapAt,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
  wait,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

const SOLVENT_STORE = { lat: 37.399745, lng: -121.89947 };
const EAST_WALL = { lat: 37.399745, lng: -121.89938 };
const NOTE = 'Solvent store behind the east wall — do NOT open';

async function mapReady(page: Page) {
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(page);
}

test('site staff warn a firefighter about the solvent store: within 30 m and not before, once, with a receipt', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const scene = await createScene(browser, { title: 'Site knowledge' });
  try {
    const staff = await joinScene(browser, scene, {
      name: 'Meera',
      org: 'Site staff',
      team: 'Plant engineer',
      device: 'desktop-chrome',
      geo: offsetM(SOLVENT_STORE, 0, -120),
    });
    await mapReady(staff.page);
    await staff.page.getByRole('button', { name: 'Add site knowledge' }).click();
    await staff.page.locator('[data-draw-tool="feature"]').click();
    await centreMap(staff.page, SOLVENT_STORE, 19);
    await clickMapAt(staff.page, SOLVENT_STORE);
    const form = staff.page.getByRole('form', { name: 'Describe the annotation' });
    await expect(form.getByRole('heading', { name: 'Site knowledge: Solvent store' })).toBeVisible();
    await form.locator('[data-knowledge-type="hazardous_material"]').click();
    await form.locator('#knowledge-note').fill(NOTE);
    await form.getByRole('button', { name: 'Critical' }).click();
    await form.getByRole('button', { name: 'Save to map' }).click();
    await expect(form).toBeHidden({ timeout: 15_000 });
    const created = incidentEvents(scene.incidentId).find((event) => event.type === 'annotation.created');
    expect(created!.payload).toMatchObject({
      category: 'hazard',
      severity: 'critical',
      knowledgeType: 'hazardous_material',
      structureRef: 'Solvent store',
      note: NOTE,
    });

    // The firefighter walks west toward the east wall, stopping 45 m out.
    const firefighter = await joinScene(browser, scene, {
      name: 'Fiona',
      org: 'Fire',
      team: 'Engine 2',
      geo: offsetM(EAST_WALL, 0, 90),
      shareLocation: true,
    });
    const warning = firefighter.page.locator('[data-knowledge-warning]');
    await moveAlong(firefighter.context, [offsetM(EAST_WALL, 0, 90), offsetM(EAST_WALL, 0, 45)], 3);
    await wait(8_000);
    await expect(warning).toHaveCount(0);

    await moveAlong(firefighter.context, [offsetM(EAST_WALL, 0, 45), offsetM(EAST_WALL, 0, 20)], 3);
    await expect(warning).toBeVisible({ timeout: 25_000 });
    await expect(warning).toContainText(
      new RegExp(`^Warning near you: ${NOTE} \\(from Plant engineer Meera, \\d{2}:\\d{2}\\)`),
    );
    await warning.getByRole('button', { name: 'Got it' }).click();
    await expect(warning).toHaveCount(0);

    // Away and back: it does not show again.
    await moveAlong(firefighter.context, [offsetM(EAST_WALL, 0, 20), offsetM(EAST_WALL, 0, 60), offsetM(EAST_WALL, 0, 15)], 4);
    await wait(6_000);
    await expect(warning).toHaveCount(0);

    await expect
      .poll(() =>
        incidentEvents(scene.incidentId)
          .filter((event) => event.type === 'receipt.updated')
          .map((event) => event.payload as { subject?: string; participantId: string; ackedAt?: number })
          .filter((receipt) => receipt.subject === 'knowledge' && receipt.ackedAt)
          .map((receipt) => receipt.participantId),
      )
      .toEqual([firefighter.participantId]);

    await mapReady(scene.owner);
    await scene.owner.getByRole('button', { name: 'Site warnings' }).click();
    const item = scene.owner.locator('[data-knowledge-list] [data-knowledge-item]').first();
    await expect(item).toContainText(NOTE);
    await expect(item.locator('[data-knowledge-acks]')).toHaveText('Acknowledged by Fiona');
  } finally {
    await scene.close();
  }
});

test('the owner promotes a site-plan hazard; a crew assigned a sector containing it is warned at once', async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Site knowledge sector' });
  try {
    const crew = await joinScene(browser, scene, {
      name: 'Carl',
      org: 'Fire',
      team: 'Crew C',
      geo: offsetM(SOLVENT_STORE, 150, 0),
      shareLocation: true,
    });
    await mapReady(scene.owner);
    await scene.owner.getByRole('button', { name: 'Site warnings' }).click();
    await scene.owner
      .locator('[data-site-hazard="Solvent store"]')
      .getByRole('button', { name: 'Make active warning' })
      .click();
    await expect(scene.owner.locator('[data-knowledge-item]')).toHaveCount(1, { timeout: 10_000 });
    await expect(scene.owner.locator('[data-site-hazard="Solvent store"]')).toHaveCount(0);

    await wait(3_000);
    await expect(crew.page.locator('[data-knowledge-warning]')).toHaveCount(0);

    const corner = (north: number, east: number) => {
      const point = offsetM(SOLVENT_STORE, north, east);
      return [point.lng, point.lat];
    };
    const ring = [corner(-60, -60), corner(-60, 60), corner(60, 60), corner(60, -60), corner(-60, -60)];
    const response = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/annotations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scene.ownerToken}` },
      body: JSON.stringify({
        kind: 'polygon',
        category: 'search_sector',
        label: 'Search sector',
        geometry: { type: 'Polygon', coordinates: [ring] },
        assignedTeam: 'Crew C',
      }),
    });
    expect(response.status).toBe(201);
    const assignedAt = Date.now();
    const warning = crew.page.locator('[data-knowledge-warning]');
    await expect(warning).toBeVisible({ timeout: 10_000 });
    expect(Date.now() - assignedAt).toBeLessThan(10_000);
    await expect(warning).toContainText(/^Warning in your sector S-1: Solvent store: hazardous material on the site plan\./);
  } finally {
    await scene.close();
  }
});
