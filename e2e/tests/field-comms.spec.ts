import { expect, test, type Page } from '@playwright/test';
import {
  SERVER_URL,
  TANK_3,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
  wait,
  type Scene,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

async function ownerReady(scene: Scene) {
  await expect(scene.owner.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(scene.owner);
}

async function ownerSays(owner: Page, text: string) {
  const panel = owner.locator('.messages-panel:visible');
  await panel.locator('#quick-message').fill(text);
  await panel.getByRole('button', { name: 'Send message' }).click();
}

async function openMessages(page: Page) {
  await page.getByRole('tab', { name: /Messages/ }).click();
  return page.locator('.messages-panel:visible');
}

/** Press and hold an element with the mouse for a while. */
async function hold(page: Page, selector: string, ms: number) {
  await page.locator(selector).hover();
  const box = await page.locator(selector).boundingBox();
  if (!box) throw new Error(`${selector} is not on screen`);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  await page.mouse.up();
}

function maydays(incidentId: string) {
  return incidentEvents(incidentId)
    .filter((event) => event.type === 'message.sent')
    .map((event) => event.payload as { tag?: string; recipients?: string[]; context?: { lat: number; lng: number } })
    .filter((message) => message.tag === 'mayday');
}

test.describe('on a field phone', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
  });

  test('one tap on "Copy" reaches the sender within 2 s', async ({ browser }) => {
    test.setTimeout(120_000);
    const scene = await createScene(browser, { title: 'Quick reply' });
    try {
      const crew = await joinScene(browser, scene, { name: 'Ana Crew', org: 'Fire', team: 'Crew 1' });
      await ownerReady(scene);
      await ownerSays(scene.owner, 'Hold position at the east gate');
      const panel = await openMessages(crew.page);
      const row = panel.locator('.message-row', { hasText: 'Hold position at the east gate' });
      await expect(row).toBeVisible({ timeout: 15_000 });
      const tappedAt = Date.now();
      await row.getByRole('button', { name: 'Copy', exact: true }).click();
      const reply = scene.owner.locator('.messages-panel:visible [data-reply-from="Ana Crew"]');
      await expect(reply).toContainText('Copy', { timeout: 2_000 });
      expect(Date.now() - tappedAt).toBeLessThan(2_000);
      await expect(row.getByRole('button', { name: 'Copy', exact: true })).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await scene.close();
    }
  });

  test('MAYDAY needs a 2 s hold; then command and everyone within 200 m get it with the location', async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const scene = await createScene(browser, { title: 'Mayday' });
    try {
      const caller = await joinScene(browser, scene, {
        name: 'Max Mayday',
        org: 'Fire',
        geo: TANK_3,
        shareLocation: true,
      });
      const near = await joinScene(browser, scene, {
        name: 'Nina Near',
        org: 'Fire',
        geo: offsetM(TANK_3, 120, 0),
        shareLocation: true,
      });
      const far = await joinScene(browser, scene, {
        name: 'Fred Far',
        org: 'Police',
        geo: offsetM(TANK_3, 450, 0),
        shareLocation: true,
      });
      await ownerReady(scene);
      // Everyone's position is known before the call goes out.
      await expect
        .poll(
          async () => {
            const response = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/state`, {
              headers: { authorization: `Bearer ${scene.ownerToken}` },
            });
            const body = (await response.json()) as { participants: { id: string; position: unknown }[] };
            return [caller, near, far].every((person) =>
              body.participants.some((participant) => participant.id === person.participantId && participant.position),
            );
          },
          { timeout: 30_000 },
        )
        .toBe(true);

      // A 1 s press is an accident: nothing is sent.
      await hold(caller.page, '.mayday-button', 1_000);
      await wait(2_500);
      expect(maydays(scene.incidentId)).toHaveLength(0);

      await hold(caller.page, '.mayday-button', 2_300);
      await expect.poll(() => maydays(scene.incidentId).length, { timeout: 10_000 }).toBe(1);
      const [mayday] = maydays(scene.incidentId);
      const ownerId = (
        (await (
          await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/state`, {
            headers: { authorization: `Bearer ${scene.ownerToken}` },
          })
        ).json()) as { participants: { id: string; isSelf: boolean }[] }
      ).participants.find((participant) => participant.isSelf)!.id;
      expect(mayday!.recipients).toEqual([near.participantId, ownerId].sort());
      expect(Math.abs(mayday!.context!.lat - TANK_3.lat)).toBeLessThan(0.0002);

      for (const page of [scene.owner, near.page]) {
        const alert = page.getByRole('alertdialog').filter({ hasText: 'MAYDAY — Max Mayday needs help' });
        await expect(alert).toBeVisible({ timeout: 10_000 });
        await expect(alert.locator('[data-urgent-location]')).toBeVisible();
      }
      await expect(near.page.locator('[data-urgent-location]')).toContainText(/Location: 1[0-4]\d m from you/);
      await wait(2_000);
      await expect(far.page.getByRole('alertdialog')).toHaveCount(0);
    } finally {
      await scene.close();
    }
  });

  test('a 3 s voice note is uploaded and plays on the other side', async ({ browser }) => {
    test.setTimeout(120_000);
    const scene = await createScene(browser, { title: 'Voice note' });
    try {
      const crew = await joinScene(browser, scene, { name: 'Vic Voice', org: 'Fire' });
      await ownerReady(scene);
      const panel = await openMessages(crew.page);
      const mic = panel.locator('[data-voice-mime]');
      await expect(mic).toHaveAttribute('data-voice-mime', /^audio\/webm/);
      await hold(crew.page, '.messages-panel:visible [data-voice-mime]', 3_000);
      await expect(mic).toHaveAttribute('data-voice-state', 'idle', { timeout: 15_000 });

      const note = scene.owner.locator('.messages-panel:visible [data-voice-note]').first();
      await expect(note).toBeVisible({ timeout: 15_000 });
      const durationMs = Number(await note.getAttribute('data-voice-duration-ms'));
      expect(durationMs).toBeGreaterThan(2_500);
      expect(durationMs).toBeLessThan(4_000);
      await expect(note).toContainText('0:03');
      // Playable: the browser loads the clip and starts playing it.
      const played = await note.locator('audio').evaluate(async (audio: HTMLAudioElement) => {
        if (audio.readyState < 1) {
          await new Promise((resolve, reject) => {
            audio.addEventListener('loadedmetadata', resolve, { once: true });
            audio.addEventListener('error', () => reject(new Error('audio error')), { once: true });
          });
        }
        audio.muted = true;
        await audio.play();
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { error: audio.error, time: audio.currentTime };
      });
      expect(played.error).toBeNull();
      expect(played.time).toBeGreaterThan(0);
      const media = incidentEvents(scene.incidentId)
        .filter((event) => event.type === 'message.sent')
        .flatMap((event) => (event.payload as { attachments: { kind: string; mime: string }[] }).attachments);
      expect(media).toEqual([expect.objectContaining({ kind: 'voice', mime: 'audio/webm' })]);
    } finally {
      await scene.close();
    }
  });

  test('the field view shows the latest three messages in big type, long ones cut with "more"', async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const scene = await createScene(browser, { title: 'Field view' });
    try {
      const crew = await joinScene(browser, scene, { name: 'Fay Field', org: 'Fire' });
      await ownerReady(scene);
      for (const text of ['First update', 'Second update', 'Third update']) await ownerSays(scene.owner, text);
      const long = `Branch 2 report: ${'the north stairwell is filling with smoke and the crew needs relief, '.repeat(3)}`.slice(0, 220);
      await ownerSays(scene.owner, long);

      const panel = await openMessages(crew.page);
      const rows = panel.locator('.message-row');
      await expect(rows.last()).toContainText('Branch 2 report', { timeout: 15_000 });
      await expect(rows).toHaveCount(3);
      await expect(panel.locator('.message-row', { hasText: 'First update' })).toHaveCount(0);
      const text = rows.last().locator('.message-text-big');
      await expect(text).toContainText('…');
      const shown = (await text.innerText()).replace(/\s*more$/, '');
      expect(shown.length).toBeLessThanOrEqual(141);
      await text.getByRole('button', { name: 'more' }).click();
      await expect(rows.last().locator('.message-text-big')).toHaveText(long);
    } finally {
      await scene.close();
    }
  });
});

test.describe('on iOS Safari', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'iphone-14', 'The AAC fallback is a WebKit behaviour.');
  });

  test('voice notes record AAC in MP4 when WebM is not available', async ({ browser }) => {
    test.setTimeout(120_000);
    const scene = await createScene(browser, { title: 'Voice fallback' });
    try {
      const crew = await joinScene(browser, scene, { name: 'Ivy Iphone', org: 'Fire', device: 'iphone-14' });
      const supported = await crew.page.evaluate(() => ({
        webm: typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus'),
        recorder: typeof MediaRecorder !== 'undefined',
      }));
      test.skip(!supported.recorder, 'This WebKit build has no MediaRecorder.');
      const panel = await openMessages(crew.page);
      const mic = panel.locator('[data-voice-mime]');
      if (supported.webm) await expect(mic).toHaveAttribute('data-voice-mime', /^audio\/webm/);
      else await expect(mic).toHaveAttribute('data-voice-mime', /^audio\/(mp4|aac)/);
    } finally {
      await scene.close();
    }
  });
});
