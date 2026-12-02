import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { devices, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';
import { setNetwork } from '../helpers/network.js';

const metricsPath = resolve(dirname(fileURLToPath(import.meta.url)), '../report/metrics.json');

interface RealtimeStatsResponse {
  sockets: Array<{
    socketId: string;
    role: string;
    quality: 'good' | 'poor' | 'bad' | 'very_bad';
    downlinkMbps: number | null;
    rttMs: number | null;
    tickBudgetBytes: number;
    droppedFrames: number;
    coalescedItems: number;
    sentBytes: number;
    videoFramesSent: number;
    recentVideoFps: number;
    videoMode: '5fps' | '1fps' | 'thumbnail_5s' | 'paused';
  }>;
  serverTime: number;
}

async function mergeMetricsReport(patch: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(metricsPath), { recursive: true });
  let existing: Record<string, unknown> = {};
  try {
    const raw = await readFile(metricsPath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    existing = {};
  }
  const merged = {
    ...existing,
    ...patch,
    generatedAt: new Date().toISOString(),
  };
  await writeFile(metricsPath, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
}

test('edge profile (100 kbps) delivers urgent broadcast under 3s while video fps drops to <= 1', async ({
  browser,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'pixel-7',
    'Edge bandwidth priority test targets the pixel-7 mobile project',
  );
  test.setTimeout(60_000);

  const contexts: BrowserContext[] = [];
  let ownerPage: Page | undefined;
  let mobilePage: Page | undefined;

  try {
    const ownerContext = await browser.newContext(devices['Desktop Chrome']);
    contexts.push(ownerContext);
    ownerPage = await ownerContext.newPage();

    const { incidentId, inviteUrl } = await createIncidentAsOperator(ownerPage);
    await ownerPage.goto(`/ops/incidents/${incidentId}`);
    await expect(ownerPage.locator('.incident-workspace')).toHaveAttribute(
      'data-connection-state',
      'connected',
      { timeout: 10_000 },
    );

    const ownerToken = await ownerPage.evaluate(
      (id) => window.sessionStorage.getItem(`incident-session:${id}`),
      incidentId,
    );
    expect(ownerToken).toBeTruthy();

    // Start 5 fps drone video stream (~2.5 KB/frame -> ~100 kbps raw)
    const startResponse = await ownerPage.evaluate(
      async ({ id, token }) => {
        const res = await fetch(`http://127.0.0.1:3001/api/incidents/${id}/drones/stream/start`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            name: 'UAV 02 Edge Test',
            fps: 5,
            frameBytes: 2500,
          }),
        });
        return { ok: res.ok, body: await res.json() };
      },
      { id: incidentId, token: ownerToken! },
    );
    expect(startResponse.ok).toBe(true);
    const droneId = (startResponse.body as { droneId: string }).droneId;

    // Join field responder on Pixel 7
    const mobileContext = await browser.newContext(devices['Pixel 7']);
    contexts.push(mobileContext);
    mobilePage = await mobileContext.newPage();
    await mobilePage.goto(inviteUrl);
    await mobilePage.getByLabel('Your name').fill('Edge Phone Responder');
    await mobilePage.getByRole('button', { name: 'Fire', exact: true }).click();
    await mobilePage.getByRole('button', { name: 'On scene (phone)' }).click();
    await mobilePage.getByRole('button', { name: 'Join incident' }).click();
    await mobilePage.waitForURL(/\/i\/[^/]+$/);

    await mobilePage
      .getByRole('dialog', { name: 'Quick map guide' })
      .getByRole('button', { name: 'Skip' })
      .click();
    const notNow = mobilePage.getByRole('button', { name: 'Not now' });
    if (await notNow.isVisible()) {
      await notNow.click();
    }

    await expect(mobilePage.locator('.incident-workspace')).toHaveAttribute(
      'data-connection-state',
      'connected',
      { timeout: 10_000 },
    );

    // Confirm frames initially arrive on the phone under good network
    await mobilePage.getByRole('tab', { name: 'Drones' }).click();
    const mobileVideoCard = mobilePage.locator(`.bottom-sheet [data-video-drone-id="${droneId}"]`);
    await expect(mobileVideoCard).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(async () => Number((await mobileVideoCard.getAttribute('data-video-frames')) ?? '0'), {
        timeout: 10_000,
      })
      .toBeGreaterThanOrEqual(2);

    // Switch mobile phone to edge network profile (100 kbps, 800ms latency)
    await setNetwork(mobilePage, 'edge');

    const readStats = async (): Promise<RealtimeStatsResponse> => {
      return ownerPage!.evaluate(
        async ({ id, token }) => {
          const res = await fetch(`http://127.0.0.1:3001/api/incidents/${id}/realtime-stats`, {
            headers: { authorization: `Bearer ${token}` },
          });
          return (await res.json()) as RealtimeStatsResponse;
        },
        { id: incidentId, token: ownerToken! },
      );
    };

    // Wait for server scheduler adaptation on the phone socket + sliding FPS window <= 1 fps
    let adaptedStats: RealtimeStatsResponse['sockets'][number] | undefined;
    await expect
      .poll(
        async () => {
          const stats = await readStats();
          const fieldSocket = stats.sockets.find((sock) => sock.role === 'field');
          adaptedStats = fieldSocket;
          const clientFps = Number((await mobileVideoCard.getAttribute('data-video-fps')) ?? '99');
          return (
            fieldSocket !== undefined &&
            fieldSocket.videoMode !== '5fps' &&
            fieldSocket.recentVideoFps <= 1 &&
            clientFps <= 1
          );
        },
        { timeout: 15_000, intervals: [500] },
      )
      .toBe(true);

    // Broadcast urgent P0 message from owner desktop while edge video stream is running
    const urgentText = `URGENT EDGE CHECK-IN ${Date.now()}`;
    const ownerComposer = ownerPage.locator('.right-panel .message-composer');
    await ownerComposer.locator('#quick-message').fill(urgentText);
    const urgentToggle = ownerComposer.getByRole('button', { name: 'Mark message urgent' });
    await urgentToggle.click();
    await expect(urgentToggle).toHaveAttribute('aria-pressed', 'true');

    const sendStartedAt = performance.now();
    await ownerComposer.getByRole('button', { name: 'Send message' }).click();

    const phoneUrgentDialog = mobilePage.getByRole('alertdialog');
    await expect(phoneUrgentDialog).toBeVisible({ timeout: 3_000 });
    await expect(phoneUrgentDialog).toContainText(urgentText, { timeout: 3_000 });
    const urgentLatencyMs = Math.round(performance.now() - sendStartedAt);

    expect(urgentLatencyMs).toBeLessThan(3_000);

    const mobileFpsDuringUrgent = Number(
      (await mobileVideoCard.getAttribute('data-video-fps')) ?? '99',
    );
    expect(mobileFpsDuringUrgent).toBeLessThanOrEqual(1);

    const finalStats = await readStats();
    const fieldAfter = finalStats.sockets.find((sock) => sock.role === 'field') ?? adaptedStats;
    const ownerAfter = finalStats.sockets.find((sock) => sock.role === 'owner');
    expect(fieldAfter?.recentVideoFps ?? 0).toBeLessThanOrEqual(1);

    await phoneUrgentDialog.getByRole('button', { name: /Acknowledge/i }).click();
    await expect(phoneUrgentDialog).toBeHidden();

    await mergeMetricsReport({
      project: testInfo.project.name,
      edgeUrgentAndVideo: {
        networkProfile: 'edge',
        configuredDownloadBps: 100_000,
        urgentLatencyMs,
        urgentLatencyLimitMs: 3_000,
        mobileObservedVideoFps: mobileFpsDuringUrgent,
        serverReportedVideoFps: fieldAfter?.recentVideoFps ?? 0,
        videoFpsLimit: 1,
        phoneSocket: fieldAfter ?? null,
        ownerSocket: ownerAfter ?? null,
      },
    });

    await ownerPage.evaluate(
      async ({ id, token, targetDroneId }) => {
        await fetch(`http://127.0.0.1:3001/api/incidents/${id}/drones/stream/stop`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ droneId: targetDroneId }),
        });
      },
      { id: incidentId, token: ownerToken!, targetDroneId: droneId },
    );
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
