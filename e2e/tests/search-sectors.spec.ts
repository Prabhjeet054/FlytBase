import { expect, test, type Page } from '@playwright/test';
import { moveAlong, setGeo } from '../helpers/geo.js';
import {
  SERVER_URL,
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

const PARK_CENTRE = { lat: 37.421, lng: -121.92 };

/** Three side-by-side strips (west → east) across the park, 100 m each. */
function strip(index: number): number[][] {
  const west = offsetM(PARK_CENTRE, -80, -150 + index * 100);
  const east = offsetM(PARK_CENTRE, 80, -150 + (index + 1) * 100);
  const ring = [
    [west.lng, west.lat],
    [east.lng, west.lat],
    [east.lng, east.lat],
    [west.lng, east.lat],
  ];
  return [...ring, ring[0]!];
}

function stripCentre(index: number) {
  return offsetM(PARK_CENTRE, 0, -100 + index * 100);
}

async function postSector(token: string, incidentId: string, ring: number[][], team?: string) {
  return fetch(`${SERVER_URL}/api/incidents/${incidentId}/annotations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      kind: 'polygon',
      category: 'search_sector',
      label: 'Search sector',
      geometry: { type: 'Polygon', coordinates: [ring] },
      ...(team ? { assignedTeam: team, sectorStatus: 'searching' } : {}),
    }),
  });
}

async function mapReady(page: Page) {
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(page);
}

test('the coordinator splits a search area into sectors; an overlapping sector is refused', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Park split', site: 'park' });
  try {
    await mapReady(scene.owner);
    await scene.owner.waitForTimeout(1_500);
    await scene.owner.getByRole('button', { name: 'Add to the map' }).click();
    await scene.owner.locator('[data-draw-tool="polygon"]').click();
    await centreMap(scene.owner, PARK_CENTRE, 16);
    const corners = [
      offsetM(PARK_CENTRE, 80, -150),
      offsetM(PARK_CENTRE, 80, 150),
      offsetM(PARK_CENTRE, -80, 150),
      offsetM(PARK_CENTRE, -80, -150),
    ];
    for (const corner of corners) {
      await clickMapAt(scene.owner, corner);
      await scene.owner.waitForTimeout(250);
    }
    await clickMapAt(scene.owner, corners[0]!);
    const form = scene.owner.getByRole('form', { name: 'Describe the annotation' });
    await form.locator('[data-category="search_sector"]').click();
    await form.locator('#annotation-label').fill('Search sector');
    await form.locator('#sector-split-count').fill('3');
    await form.locator('[data-split-mode="strips"]').click();
    await form.getByRole('button', { name: 'Save to map' }).click();
    await expect(form).toBeHidden({ timeout: 15_000 });

    await expect
      .poll(
        () =>
          incidentEvents(scene.incidentId)
            .filter((event) => event.type === 'annotation.created')
            .map((event) => event.payload.callsign),
        { timeout: 10_000 },
      )
      .toEqual(['S-1', 'S-2', 'S-3']);

    const overlapping = offsetM(PARK_CENTRE, 0, 0);
    const ring = [
      [overlapping.lng - 0.0003, overlapping.lat - 0.0003],
      [overlapping.lng + 0.0003, overlapping.lat - 0.0003],
      [overlapping.lng + 0.0003, overlapping.lat + 0.0003],
      [overlapping.lng - 0.0003, overlapping.lat + 0.0003],
      [overlapping.lng - 0.0003, overlapping.lat - 0.0003],
    ];
    const refused = await postSector(scene.ownerToken, scene.incidentId, ring);
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as {
      code: string;
      message: string;
      overlap: { callsign: string; overlap: number[][][][]; areaM2: number };
    };
    expect(body.code).toBe('overlap');
    expect(body.message).toMatch(/overlaps S-\d by \d+ m²/);
    expect(body.overlap.areaM2).toBeGreaterThan(100);
    expect(body.overlap.overlap[0]![0]!.length).toBeGreaterThanOrEqual(4);
  } finally {
    await scene.close();
  }
});

test('park search: a volunteer straying into another team sector is nudged; the board puts S-3 first', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const scene = await createScene(browser, { title: 'Park search', site: 'park' });
  try {
    for (const [index, team] of ['Crew A', 'Crew B', 'Crew C'].entries()) {
      const response = await postSector(scene.ownerToken, scene.incidentId, strip(index), team);
      expect(response.status, await response.text()).toBe(201);
    }

    const volunteer = await joinScene(browser, scene, {
      name: 'Vera Volunteer',
      org: 'Other',
      team: 'Crew A',
      geo: stripCentre(0),
      shareLocation: true,
    });
    const searcher = await joinScene(browser, scene, {
      name: 'Sam Searcher',
      org: 'Other',
      team: 'Crew B',
      geo: offsetM(stripCentre(1), -60, -30),
      shareLocation: true,
    });
    await expect(volunteer.page.locator('[data-own-sector]').first()).toHaveText(/^Your sector S-1/, {
      timeout: 20_000,
    });

    // Crew B sweeps part of S-2; Vera walks east out of S-1 into S-2.
    const sweep = moveAlong(
      searcher.context,
      [
        offsetM(stripCentre(1), -60, -30),
        offsetM(stripCentre(1), 60, -30),
        offsetM(stripCentre(1), 60, 0),
        offsetM(stripCentre(1), -60, 0),
      ],
      3,
    );
    await moveAlong(volunteer.context, [stripCentre(0), offsetM(stripCentre(0), 0, 90)], 4);
    await setGeo(volunteer.context, offsetM(stripCentre(0), 0, 90).lat, offsetM(stripCentre(0), 0, 90).lng);
    const nudge = volunteer.page.locator('[data-sector-nudge]').first();
    await expect(nudge).toBeVisible({ timeout: 20_000 });
    await expect(nudge).toHaveText("You are in S-2 (Crew B's sector). Your sector is S-1.");
    await sweep;

    await mapReady(scene.owner);
    await scene.owner.getByRole('button', { name: 'Sectors' }).click();
    const rows = scene.owner.locator('[data-sector-board] tbody tr');
    await expect
      .poll(async () => rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-sector-row'))), {
        timeout: 30_000,
      })
      .toEqual(['S-3', expect.stringMatching(/^S-[12]$/), expect.stringMatching(/^S-[12]$/)]);
    await expect(rows.first().locator('[data-coverage]')).toHaveText('0%');
    await expect
      .poll(async () => Number((await rows.nth(2).locator('[data-coverage]').innerText()).replace('%', '')), {
        timeout: 30_000,
      })
      .toBeGreaterThan(0);
  } finally {
    await scene.close();
  }
});
