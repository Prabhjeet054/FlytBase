import { expect, test, type Page } from '@playwright/test';
import { setNetwork } from '../helpers/network.js';
import { createScene, dismissCoach, incidentEvents, joinScene, wait, type Joined, type Scene } from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

const ORDER = 'ALL CREWS PULL BACK NOW';

async function joinCrews(browser: Parameters<typeof createScene>[0], scene: Scene, names: string[]) {
  const crews: Joined[] = [];
  for (const [index, name] of names.entries()) {
    crews.push(
      await joinScene(browser, scene, {
        name,
        org: 'Fire',
        team: `Crew ${index + 1}`,
        ...(index === 0 ? { phone: '+1 555 0101' } : {}),
      }),
    );
  }
  await expect(scene.owner.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(scene.owner);
  return crews;
}

async function sendOrder(owner: Page) {
  const panel = owner.locator('.messages-panel:visible');
  await panel.getByRole('button', { name: 'Mark message urgent' }).click();
  await panel.getByRole('button', { name: ORDER }).click();
  await expect(panel.locator('#quick-message')).toHaveValue(ORDER);
  await panel.getByRole('button', { name: 'Send message' }).click();
}

function takeover(page: Page) {
  return page.getByRole('alertdialog').filter({ hasText: ORDER });
}

function recipientRow(owner: Page, name: string) {
  return owner.locator(`[data-urgent-delivery] [data-recipient="${name}"]`);
}

test('commander orders a pull-back: three phones are taken over, two acknowledge, the panel shows 2/3 with times; it cannot be dismissed', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const scene = await createScene(browser, { title: 'Urgent pull back' });
  try {
    const crews = await joinCrews(browser, scene, ['Ana Crew', 'Ben Crew', 'Cal Crew']);
    await sendOrder(scene.owner);
    for (const crew of crews) await expect(takeover(crew.page)).toBeVisible({ timeout: 10_000 });

    // No way out but ACKNOWLEDGE: Escape, back, tapping outside the button.
    const cal = crews[2]!.page;
    await cal.keyboard.press('Escape');
    await cal.goBack().catch(() => undefined);
    await cal.mouse.click(5, 5);
    await cal.mouse.click(200, 120);
    await wait(500);
    await expect(takeover(cal)).toBeVisible();

    for (const crew of crews.slice(0, 2)) {
      await takeover(crew.page).getByRole('button', { name: 'ACKNOWLEDGE' }).click();
      await expect(takeover(crew.page)).toHaveCount(0);
    }
    const panel = scene.owner.locator('[data-urgent-delivery]');
    await expect(panel.getByRole('heading', { name: 'Acknowledged 2/3' })).toBeVisible({ timeout: 10_000 });
    for (const name of ['Ana Crew', 'Ben Crew']) {
      await expect(recipientRow(scene.owner, name)).toHaveAttribute('data-delivery-state', 'acknowledged');
      await expect(recipientRow(scene.owner, name)).toContainText(/Acknowledged \d{2}:\d{2}:\d{2}/);
    }
    await expect(recipientRow(scene.owner, 'Cal Crew')).toHaveAttribute('data-delivery-state', 'seen');
  } finally {
    await scene.close();
  }
});

test('a phone offline at send time: not delivered, escalated after 30 s, the order comes first on reconnect, then 3/3; every step is in the log', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const scene = await createScene(browser, { title: 'Urgent offline' });
  try {
    const crews = await joinCrews(browser, scene, ['Ana Crew', 'Ben Crew', 'Dee Deadspot']);
    const dee = crews[2]!;
    // Record every socket frame Dee's phone receives, per connection.
    const frames: { socket: number; payload: string }[] = [];
    let sockets = 0;
    dee.page.on('websocket', (socket) => {
      const index = (sockets += 1);
      socket.on('framereceived', (frame) => {
        frames.push({ socket: index, payload: typeof frame.payload === 'string' ? frame.payload : frame.payload.toString('utf8') });
      });
    });
    await dee.page.reload();
    await dismissCoach(dee.page);
    await expect(dee.page.locator('.incident-workspace')).toHaveAttribute('data-connection-state', 'connected', {
      timeout: 15_000,
    });

    await setNetwork(dee.page, 'offline');
    await expect(dee.page.locator('.incident-workspace')).not.toHaveAttribute('data-connection-state', 'connected', {
      timeout: 30_000,
    });
    const socketsBefore = sockets;
    const sentAt = Date.now();
    await sendOrder(scene.owner);
    // Some backlog that must not come before the order.
    const panel = scene.owner.locator('.messages-panel:visible');
    await panel.locator('#quick-message').fill('Water supply moved to hydrant 4');
    await panel.getByRole('button', { name: 'Send message' }).click();

    for (const crew of crews.slice(0, 2)) {
      await takeover(crew.page).getByRole('button', { name: 'ACKNOWLEDGE' }).click();
    }
    const deeRow = recipientRow(scene.owner, 'Dee Deadspot');
    await expect(deeRow).toHaveAttribute('data-delivery-state', 'not_delivered', { timeout: 10_000 });
    await expect(deeRow).toContainText(/Not delivered — Offline since \d{2}:\d{2}:\d{2}/, { timeout: 30_000 });

    // Escalated and highlighted, with Resend, once 30 s pass.
    await expect(deeRow).toHaveAttribute('data-escalated', 'true', { timeout: 40_000 });
    expect(Date.now() - sentAt).toBeGreaterThanOrEqual(29_000);
    await expect(deeRow).toHaveAttribute('data-overdue', 'true');
    await expect(deeRow.getByRole('button', { name: 'Resend' })).toBeVisible();
    await expect(scene.owner.locator('[data-recipient="Ana Crew"]')).toHaveAttribute('data-escalated', 'false');

    await setNetwork(dee.page, 'good');
    // Reconnect backoff is up to 10 s; the order must show as soon as it is back.
    await expect(dee.page.locator('.incident-workspace')).toHaveAttribute('data-connection-state', 'connected', {
      timeout: 45_000,
    });
    await expect(takeover(dee.page)).toBeVisible({ timeout: 10_000 });
    // On the new connection the urgent order arrived before any backlog.
    const fresh = frames.filter((frame) => frame.socket > socketsBefore).map((frame) => frame.payload);
    const urgentAt = fresh.findIndex((payload) => payload.includes('"urgent.pending"') && payload.includes(ORDER));
    const backlogAt = fresh.findIndex(
      (payload) => payload.includes('"events.batch"') || payload.includes('"snapshot"') || payload.includes('"incident-event"'),
    );
    expect(urgentAt).toBeGreaterThanOrEqual(0);
    expect(backlogAt).toBeGreaterThan(urgentAt);

    await takeover(dee.page).getByRole('button', { name: 'ACKNOWLEDGE' }).click();
    await expect(
      scene.owner.locator('[data-urgent-delivery]').getByRole('heading', { name: 'Acknowledged 3/3' }),
    ).toBeVisible({ timeout: 15_000 });

    // The log settles any dispute: the order, then each recipient's receipts, in seq order, with times.
    const events = incidentEvents(scene.incidentId);
    const sent = events.find(
      (event) => event.type === 'message.sent' && (event.payload as { body: string }).body === ORDER,
    )!;
    const orderId = (sent.payload as { id: string }).id;
    expect(sent.occurredAt).toBeGreaterThan(0);
    expect(sent.recordedAt).toBeGreaterThanOrEqual(sent.occurredAt - 5_000);
    expect((sent.payload as { recipients: string[] }).recipients.sort()).toEqual(
      crews.map((crew) => crew.participantId).sort(),
    );
    const receipts = events.filter(
      (event) => event.type === 'receipt.updated' && (event.payload as { messageId: string }).messageId === orderId,
    );
    expect(receipts.every((event) => event.seq > sent.seq && event.recordedAt > 0)).toBe(true);
    for (const crew of crews) {
      const mine = receipts
        .map((event) => event.payload as { participantId: string; ackedAt?: number; readAt?: number })
        .filter((receipt) => receipt.participantId === crew.participantId);
      expect(mine.some((receipt) => typeof receipt.ackedAt === 'number')).toBe(true);
    }
    const escalated = events.filter((event) => event.type === 'message.escalated');
    expect(escalated[0]!.payload).toMatchObject({ messageId: orderId, participantIds: [dee.participantId], by: 'auto' });
    expect(escalated[0]!.seq).toBeGreaterThan(sent.seq);
  } finally {
    await scene.close();
  }
});
