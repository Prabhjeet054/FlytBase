import { expect, test, type Page } from '@playwright/test';
import {
  SERVER_URL,
  TANK_3,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
  selfParticipantId,
  type Joined,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

interface SentMessage {
  id: string;
  body: string;
  recipients?: string[];
  audienceLabel?: string;
}

/** Records every socket frame a page receives, from a fresh load. */
async function recordFrames(page: Page): Promise<string[]> {
  const frames: string[] = [];
  page.on('websocket', (socket) => {
    socket.on('framereceived', (frame) => {
      frames.push(typeof frame.payload === 'string' ? frame.payload : frame.payload.toString('utf8'));
    });
  });
  await page.reload();
  await page.waitForURL(/\/i\/[^/]+$/);
  await dismissCoach(page);
  return frames;
}

async function ownerReady(page: Page) {
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(page);
}

function sentMessages(incidentId: string): SentMessage[] {
  return incidentEvents(incidentId)
    .filter((event) => event.type === 'message.sent')
    .map((event) => event.payload as unknown as SentMessage);
}

async function openMessages(person: Joined) {
  await person.page.getByRole('tab', { name: /Messages/ }).click();
}

async function send(page: Page, text: string) {
  await page.locator('#quick-message').fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
}

test('the pilot asks one crew leader a question: only they receive it, with delivered and read receipts', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const scene = await createScene(browser, { title: 'Direct message' });
  try {
    const leader = await joinScene(browser, scene, { name: 'Crew Leader A', org: 'Fire', team: 'Crew 1' });
    const other = await joinScene(browser, scene, { name: 'Bea Bystander', org: 'Fire', team: 'Crew 2' });
    const leaderFrames = await recordFrames(leader.page);
    const otherFrames = await recordFrames(other.page);
    await ownerReady(scene.owner);
    const ownerId = await selfParticipantId(request, scene.incidentId, scene.ownerToken);

    const question = 'Can you confirm the east gate is clear? (quiet question)';
    const panel = scene.owner.locator('.messages-panel');
    await panel.getByRole('button', { name: 'New', exact: true }).click();
    await panel.locator('[data-audience-person="Crew Leader A"]').click();
    await send(scene.owner, question);

    await expect.poll(() => sentMessages(scene.incidentId).length, { timeout: 15_000 }).toBe(1);
    const [message] = sentMessages(scene.incidentId);
    expect(message!.recipients).toEqual([leader.participantId]);

    await openMessages(leader);
    await leader.page.locator(`.messages-panel:visible [data-conversation="direct:${ownerId}"]`).click();
    const row = leader.page.locator('.messages-panel:visible .message-row', { hasText: question });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.locator('.message-team-pill')).toHaveText('Drone team');

    // Delivered and read (after a second on screen) are recorded with times.
    await expect
      .poll(
        () => {
          const receipts = incidentEvents(scene.incidentId)
            .filter((event) => event.type === 'receipt.updated')
            .map((event) => event.payload as { messageId: string; participantId: string; deliveredAt?: number; readAt?: number })
            .filter((receipt) => receipt.messageId === message!.id && receipt.participantId === leader.participantId);
          return {
            delivered: receipts.some((receipt) => typeof receipt.deliveredAt === 'number'),
            read: receipts.some((receipt) => typeof receipt.readAt === 'number'),
          };
        },
        { timeout: 20_000 },
      )
      .toEqual({ delivered: true, read: true });
    await expect(panel.locator('[data-receipts]').last()).toContainText('Read 1/1', { timeout: 15_000 });

    // The bystander's socket never carried it; the leader's did.
    expect(leaderFrames.some((frame) => frame.includes(question))).toBe(true);
    expect(otherFrames.some((frame) => frame.includes(question))).toBe(false);
    expect(otherFrames.some((frame) => frame.includes(message!.id))).toBe(false);
    await openMessages(other);
    await expect(other.page.locator('.message-row', { hasText: question })).toHaveCount(0);
    // Nor can it be fetched over REST.
    const events = await request.get(`${SERVER_URL}/api/incidents/${scene.incidentId}/events`, {
      headers: { authorization: `Bearer ${other.token}` },
    });
    expect(await events.text()).not.toContain(question);
  } finally {
    await scene.close();
  }
});

test('the hazmat lead messages everyone within 100 m of Tank 3: only people inside get it, and the event lists them', async ({
  browser,
  request,
}) => {
  test.setTimeout(180_000);
  const scene = await createScene(browser, { title: 'Area message' });
  try {
    const lead = await joinScene(browser, scene, {
      name: 'Hana Hazmat',
      org: 'Fire',
      team: 'Hazmat',
      device: 'desktop-chrome',
      geo: offsetM(TANK_3, 0, -250),
    });
    const placed = async (name: string, north: number) =>
      joinScene(browser, scene, { name, org: 'Fire', geo: offsetM(TANK_3, north, 0), shareLocation: true });
    const near1 = await placed('Ian Inside', 40);
    const near2 = await placed('Ivy Inside', -80);
    const far = await placed('Otto Outside', 160);
    const farFrames = await recordFrames(far.page);

    // Wait until command knows where everyone is.
    await expect
      .poll(
        async () => {
          const state = await request.get(`${SERVER_URL}/api/incidents/${scene.incidentId}/state`, {
            headers: { authorization: `Bearer ${scene.ownerToken}` },
          });
          const body = (await state.json()) as { participants: { id: string; position: unknown }[] };
          return [near1, near2, far].every((person) =>
            body.participants.some((participant) => participant.id === person.participantId && participant.position),
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);

    await expect(lead.page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
      timeout: 30_000,
    });
    const text = 'Vapour from Tank 3 — move upwind now';
    const panel = lead.page.locator('.messages-panel');
    await panel.getByRole('button', { name: 'New', exact: true }).click();
    await panel.locator('#audience-place').selectOption('Tank 3');
    await panel.locator('#audience-radius').fill('100');
    await panel.getByRole('button', { name: 'Message them' }).click();
    await send(lead.page, text);

    await expect.poll(() => sentMessages(scene.incidentId).length, { timeout: 15_000 }).toBe(1);
    const [message] = sentMessages(scene.incidentId);
    expect(message!.audienceLabel).toBe('within 100 m of Tank 3');
    expect(message!.recipients).toEqual([near1.participantId, near2.participantId].sort());

    for (const person of [near1, near2]) {
      await openMessages(person);
      await person.page.locator('.messages-panel:visible [data-conversation="radius:within 100 m of Tank 3"]').click();
      await expect(person.page.locator('.messages-panel:visible .message-row', { hasText: text })).toBeVisible({ timeout: 15_000 });
    }
    expect(farFrames.some((frame) => frame.includes(text))).toBe(false);
  } finally {
    await scene.close();
  }
});

test('a #Z-1 reference renders a chip that centres the map on the zone', async ({ browser }) => {
  test.setTimeout(150_000);
  const scene = await createScene(browser, { title: 'Message chips' });
  try {
    const crew = await joinScene(browser, scene, { name: 'Cara Crew', org: 'Fire', device: 'desktop-chrome' });
    const zoneCentre = offsetM(TANK_3, 0, 40);
    const corner = (north: number, east: number) => {
      const point = offsetM(zoneCentre, north, east);
      return [point.lng, point.lat];
    };
    const response = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/annotations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scene.ownerToken}` },
      body: JSON.stringify({
        kind: 'polygon',
        category: 'no_go',
        label: 'Chlorine plume',
        geometry: {
          type: 'Polygon',
          coordinates: [[corner(-20, -20), corner(-20, 20), corner(20, 20), corner(20, -20), corner(-20, -20)]],
        },
      }),
    });
    expect(response.status).toBe(201);

    await ownerReady(scene.owner);
    await scene.owner.locator('#quick-message').fill('Keep everyone out of #Z');
    await scene.owner.getByRole('option', { name: /#Z-1 Chlorine plume/ }).click();
    await expect(scene.owner.locator('#quick-message')).toHaveValue('Keep everyone out of #Z-1 ');
    await scene.owner.getByRole('button', { name: 'Map point' }).click();
    await scene.owner.getByRole('button', { name: 'Send message' }).click();

    await expect(crew.page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
      timeout: 30_000,
    });
    const row = crew.page.locator('.message-row', { hasText: 'Keep everyone out of #Z-1' });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row.locator('[data-chip="location"]')).toBeVisible();
    const chip = row.locator('[data-chip="annotation"][data-callsign="Z-1"]');
    await expect(chip).toContainText('Z-1 · Chlorine plume');
    await chip.click();
    await expect(crew.page.locator('.incident-map-canvas')).toHaveAttribute('data-focused-annotation', /.+/);
    await expect
      .poll(
        () =>
          crew.page.evaluate(() => {
            const element = document.querySelector('.incident-map-canvas') as
              | (HTMLElement & { map?: { getCenter: () => { lat: number; lng: number } } })
              | null;
            const centre = element?.map?.getCenter();
            return centre ? { lat: centre.lat, lng: centre.lng } : null;
          }),
        { timeout: 5_000 },
      )
      .toEqual({
        lat: expect.closeTo(zoneCentre.lat, 4) as unknown as number,
        lng: expect.closeTo(zoneCentre.lng, 4) as unknown as number,
      });
  } finally {
    await scene.close();
  }
});
