import { expect, test, type Page } from '@playwright/test';
import {
  BUILDING_C,
  SERVER_URL,
  createScene,
  dismissCoach,
  joinScene,
  offsetM,
  wait,
  type Scene,
} from '../helpers/scene.js';

const M30T_ID = 'd0000001-0000-4000-8000-000000000001';
const M3TD_ID = 'd0000002-0000-4000-8000-000000000002';
const BUILDING_B_ROOF = { lat: 37.39982, lng: -121.90043 };
const DOCK_ALPHA = { lat: 37.39935, lng: -121.90082 };
const DOCK_BRAVO = { lat: 37.40015, lng: -121.89955 };
const HOVER_ALT_M = 60;
const cockpitURL = process.env.COCKPIT_URL ?? 'http://127.0.0.1:4100';

// The simulator's drones are shared, so these run one at a time from Chromium.
test.describe.configure({ mode: 'serial' });

// Later specs expect each drone over its dock with heading 0: come in from the south.
test.afterAll(async () => {
  test.setTimeout(180_000);
  await Promise.all(
    [
      [M30T_ID, DOCK_ALPHA],
      [M3TD_ID, DOCK_BRAVO],
    ].map(async ([droneId, dock]) => {
      const id = droneId as string;
      const home = dock as { lat: number; lng: number };
      await hoverOver(id, offsetM(home, -30, 0));
      await hoverOver(id, home);
      await cockpit(id, 'hover');
    }),
  );
});
test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'The simulator cockpit is shared.');
});

async function cockpit(droneId: string, action: string, body: unknown = {}) {
  const response = await fetch(`${cockpitURL}/api/drones/${droneId}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${action} ${droneId} failed: ${response.status}`);
}

async function cockpitState(): Promise<{
  drones: { droneId: string; position: { lat: number; lng: number; altM: number } }[];
  incomingRequests: { requestId: string; status?: string; assignedDroneId?: string }[];
}> {
  return (await (await fetch(`${cockpitURL}/api/state`, { cache: 'no-store' })).json()) as never;
}

function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const north = (b.lat - a.lat) * 111_320;
  const east = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(north, east);
}

/** Hover a drone 60 m over a point, camera straight down (footprint about 100 × 70 m). */
async function hoverOver(droneId: string, point: { lat: number; lng: number }) {
  const drone = async () => (await cockpitState()).drones.find((item) => item.droneId === droneId)!;
  const arrived = async (
    check: (position: { lat: number; lng: number; altM: number }) => boolean,
  ) =>
    expect
      .poll(async () => check((await drone()).position), { timeout: 60_000, intervals: [500] })
      .toBe(true)
      .catch(async (error: unknown) => {
        const snapshot = await drone();
        console.log(
          'DRONE',
          JSON.stringify({
            mode: (snapshot as { flightMode?: string }).flightMode,
            position: snapshot.position,
          }),
        );
        throw error;
      });
  // Earlier specs share these drones: start from a full battery, climb, then fly across.
  await cockpit(droneId, 'recharge');
  if ((await drone()).position.altM < HOVER_ALT_M - 5) {
    await cockpit(droneId, 'takeoff', { altM: HOVER_ALT_M });
    await arrived((position) => position.altM > HOVER_ALT_M - 5);
  }
  for (const streamId of ['rgb', 'thermal'])
    await cockpit(droneId, 'gimbal', { gimbalPitchDeg: -90, streamId });
  if (metres((await drone()).position, point) >= 4) {
    await cockpit(droneId, 'goto', { ...point, altM: HOVER_ALT_M });
    await arrived((position) => metres(position, point) < 4 && position.altM > HOVER_ALT_M - 5);
  }
}

async function attach(scene: Scene, droneId: string) {
  const response = await fetch(
    `${SERVER_URL}/api/incidents/${scene.incidentId}/drones/${droneId}/attach`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${scene.ownerToken}` },
    },
  );
  expect(response.ok).toBe(true);
}

async function ownerReady(scene: Scene) {
  await expect(scene.owner.locator('.incident-map-canvas')).toHaveAttribute(
    'data-map-ready',
    'true',
    {
      timeout: 30_000,
    },
  );
  await dismissCoach(scene.owner);
  await scene.owner.getByRole('tab', { name: 'Drones' }).click();
}

function queue(owner: Page) {
  return owner.locator('[data-drone-request-queue]:visible');
}

/** Long-press a map point with a finger, as on a phone, where no card covers the map. */
async function longPressAt(page: Page, point: { lat: number; lng: number }) {
  const canvas = page.locator('.incident-map-canvas:visible');
  await expect(canvas).toHaveAttribute('data-map-ready', 'true', { timeout: 30_000 });
  const notNow = page.getByRole('button', { name: 'Not now' });
  // The location prompt appears once the map is visible; it covers the top of the map.
  await notNow.click({ timeout: 6_000 }).catch(() => undefined);
  await expect(notNow).toBeHidden();
  type MapElement = HTMLElement & {
    map?: {
      easeTo: (options: unknown) => void;
      project: (lngLat: [number, number]) => { x: number; y: number };
    };
  };
  // Find a spot where the map itself is on top, then bring the target under it.
  const spot = await page.evaluate((target) => {
    const element = Array.from(document.querySelectorAll<MapElement>('.incident-map-canvas')).find(
      (el) => el.offsetParent !== null,
    );
    if (!element?.map) return null;
    const rect = element.getBoundingClientRect();
    // High up, so the menu that opens below the finger stays clear of the bottom sheet.
    for (let fy = 0.12; fy <= 0.5; fy += 0.04) {
      for (let fx = 0.15; fx <= 0.85; fx += 0.1) {
        const x = rect.left + rect.width * fx;
        const y = rect.top + rect.height * fy;
        const hit = document.elementFromPoint(x, y);
        if (hit?.tagName === 'CANVAS' && element.contains(hit)) {
          element.map.easeTo({
            center: [target.lng, target.lat],
            zoom: 17,
            offset: [x - rect.left - rect.width / 2, y - rect.top - rect.height / 2],
            duration: 0,
          });
          return { x, y };
        }
      }
    }
    return null;
  }, point);
  if (!spot) throw new Error('No uncovered spot on the map');
  await wait(600);
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: spot.x, y: spot.y, id: 1 }],
  });
  await wait(800);
  await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function postPosition(token: string, scene: Scene, point: { lat: number; lng: number }) {
  const response = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/positions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...point, accuracyM: 5, source: 'gps' }),
  });
  expect(response.ok).toBe(true);
}

/** Every status the page has shown for a request, in order. */
async function recordStatuses(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __requestStatuses: string[] };
    w.__requestStatuses = [];
    const note = () => {
      for (const element of Array.from(document.querySelectorAll('[data-my-drone-request]'))) {
        const status = element.getAttribute('data-request-status') ?? '';
        if (w.__requestStatuses.at(-1) !== status) w.__requestStatuses.push(status);
      }
    };
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-request-status'],
    });
    note();
  });
  return () =>
    page.evaluate(() => (window as unknown as { __requestStatuses: string[] }).__requestStatuses);
}

test('a long-press request reaches the queue with a suggestion; accepted, flown, in progress automatically, done', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const scene = await createScene(browser, { title: 'Look here' });
  try {
    await attach(scene, M30T_ID);
    await attach(scene, M3TD_ID);
    await Promise.all([hoverOver(M30T_ID, DOCK_ALPHA), hoverOver(M3TD_ID, DOCK_BRAVO)]);
    // Sharing location from the start keeps the location prompt and card off the map.
    const field = await joinScene(browser, scene, {
      name: 'Fran Field',
      org: 'Fire',
      device: 'pixel-7',
      geo: offsetM(BUILDING_C, -40, 0),
      shareLocation: true,
    });
    await ownerReady(scene);
    const statuses = await recordStatuses(field.page);

    // Behind Building C: outside both footprints.
    const behind = offsetM(BUILDING_C, 25, -20);
    await longPressAt(field.page, behind);
    const asked = Date.now();
    await field.page.getByRole('menuitem', { name: 'Ask drone to look here' }).click();

    const card = queue(scene.owner).locator('[data-drone-request]').first();
    await expect(card).toBeVisible({ timeout: 2_000 + (Date.now() - asked) });
    await expect(card).toHaveAttribute('data-request-kind', 'look_at');
    await expect(card).toContainText('Fran Field');
    await expect(card.locator('[data-suggested-drone]')).not.toHaveAttribute(
      'data-suggested-drone',
      '',
    );
    await expect(card.locator('[data-suggested-drone]')).toContainText(
      /Suggested: (M30T Alpha|M3TD Bravo)/,
    );
    const requestId = (await card.getAttribute('data-drone-request'))!;
    await expect(scene.owner.locator(`[data-request-target="${requestId}"]`)).toBeAttached();

    // Accept with Drone 2: the simulator stand-in hears about it.
    await card.getByLabel('Drone to send').selectOption(M3TD_ID);
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect
      .poll(async () =>
        (await cockpitState()).incomingRequests.some(
          (item) =>
            item.requestId === requestId &&
            item.status === 'accepted' &&
            item.assignedDroneId === M3TD_ID,
        ),
      )
      .toBe(true);
    const mine = field.page.locator(`[data-my-drone-request="${requestId}"]`);
    await expect(mine).toHaveAttribute('data-request-status', 'accepted');
    await expect(mine).toContainText(/Accepted by .+ \(M3TD Bravo\)/);

    // The pilot flies Drone 2 over the target in the cockpit: in progress, with nobody pressing anything.
    await hoverOver(M3TD_ID, behind);
    await expect(mine).toHaveAttribute('data-request-status', 'in_progress', { timeout: 10_000 });
    await expect(card).toHaveAttribute('data-request-status', 'in_progress');

    await card.getByRole('button', { name: 'Done' }).click();
    await expect(mine).toHaveAttribute('data-request-status', 'done');
    await expect(mine.getByRole('button', { name: 'Open M3TD Bravo view' })).toBeVisible();
    expect(await statuses()).toEqual(['open', 'accepted', 'in_progress', 'done']);
  } finally {
    await scene.close();
  }
});

test('"Show me this again" with two drones up picks the one that sees it and opens its view', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const scene = await createScene(browser, { title: 'Show me again' });
  try {
    await attach(scene, M30T_ID);
    await attach(scene, M3TD_ID);
    await Promise.all([hoverOver(M30T_ID, BUILDING_B_ROOF), hoverOver(M3TD_ID, DOCK_BRAVO)]);
    const medic = await joinScene(browser, scene, {
      name: 'Pat Medic',
      org: 'Paramedics',
      role: 'remote',
      device: 'desktop-chrome',
    });
    await ownerReady(scene);
    await cockpit(M30T_ID, 'detection', {
      streamId: 'thermal',
      label: 'person',
      confidence: 0.92,
      ...BUILDING_B_ROOF,
    });

    const item = medic.page
      .locator('[data-incident-feed]:visible [data-feed-item="detection"]')
      .first();
    await expect(item).toContainText('Person detected', { timeout: 15_000 });
    // Under test load the simulator link can drop for a few seconds (5 s watchdog);
    // a drone whose link is lost is rightly never suggested, so ask once both are back.
    await expect
      .poll(
        async () => {
          const response = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/drones`, {
            headers: { authorization: `Bearer ${scene.ownerToken}` },
          });
          const body = (await response.json()) as {
            drones: { status: string; lastTelemetryAt: number }[];
            serverTime: number;
          };
          return body.drones.every(
            (drone) =>
              drone.status === 'connected' && body.serverTime - drone.lastTelemetryAt < 2_000,
          );
        },
        { timeout: 30_000, intervals: [500] },
      )
      .toBe(true);
    await item.getByRole('button', { name: 'Show me this again' }).click();

    // No choice offered: Drone 1 (the one that sees the roof) is picked and its view opens.
    await expect(medic.page.locator(`[data-drone-detail="${M30T_ID}"]`)).toBeVisible({
      timeout: 10_000,
    });
    const card = queue(scene.owner).locator('[data-request-kind="revisit_detection"]').first();
    await expect(card.locator('[data-suggested-drone]')).toHaveAttribute(
      'data-suggested-drone',
      M30T_ID,
    );
    await expect(card).toContainText('Suggested: M30T Alpha (already sees it)');
  } finally {
    await scene.close();
  }
});

test('"Stay on us": the watching chip shows while Crew 2 is covered, and everyone involved hears when they are lost', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const scene = await createScene(browser, { title: 'Stay on us' });
  try {
    await attach(scene, M30T_ID);
    await hoverOver(M30T_ID, DOCK_ALPHA);
    const crew = await joinScene(browser, scene, {
      name: 'Cara Crew',
      org: 'Fire',
      team: 'Crew 2',
      device: 'pixel-7',
    });
    await postPosition(crew.token, scene, offsetM(DOCK_ALPHA, 8, 5));
    await ownerReady(scene);

    await scene.owner.getByRole('tab', { name: 'People' }).click();
    await scene.owner.getByRole('button', { name: 'Watch over Crew 2' }).click();
    await scene.owner.getByRole('tab', { name: 'Drones' }).click();
    const card = queue(scene.owner).locator('[data-request-kind="follow"]').first();
    await expect(card.locator('[data-suggested-drone]')).toHaveAttribute(
      'data-suggested-drone',
      M30T_ID,
    );
    await card.getByRole('button', { name: 'Accept' }).click();

    const crewChip = crew.page.locator('[data-follow-chip]');
    const commandChip = scene.owner.locator('[data-follow-chip]');
    await expect(crewChip).toHaveText('M30T Alpha is watching Crew 2', { timeout: 10_000 });
    await expect(commandChip).toHaveText('M30T Alpha is watching Crew 2');

    // Crew 2 walks 250 m away; after 20 s out of the footprint everyone involved is told.
    await postPosition(crew.token, scene, offsetM(DOCK_ALPHA, 250, 0));
    const left = Date.now();
    await expect(crewChip).toHaveAttribute('data-coverage', 'lost', { timeout: 35_000 });
    expect(Date.now() - left).toBeGreaterThan(19_000);
    await expect(crewChip).toHaveText('M30T Alpha lost Crew 2');
    await expect(commandChip).toHaveAttribute('data-coverage', 'lost');
    await expect(
      crew.page.getByText('M30T Alpha lost Crew 2: out of view for 20 s.'),
    ).toBeVisible();
  } finally {
    await scene.close();
  }
});

test('a field participant cannot see the drone queue, in the UI or the API', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const scene = await createScene(browser, { title: 'Queue access' });
  try {
    const field = await joinScene(browser, scene, {
      name: 'Finn Field',
      org: 'Fire',
      device: 'pixel-7',
    });
    await ownerReady(scene);
    await expect(queue(scene.owner)).toBeVisible();

    await field.page.getByRole('tab', { name: 'Drones' }).click();
    await expect(field.page.locator('.drones-panel, [data-drones-panel]').first()).toBeVisible();
    await expect(field.page.locator('[data-drone-request-queue]')).toHaveCount(0);

    const denied = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/drone-requests`, {
      headers: { authorization: `Bearer ${field.token}` },
    });
    expect(denied.status).toBe(403);
    const allowed = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/drone-requests`, {
      headers: { authorization: `Bearer ${scene.ownerToken}` },
    });
    expect(allowed.status).toBe(200);
  } finally {
    await scene.close();
  }
});
