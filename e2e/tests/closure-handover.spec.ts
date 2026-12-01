import { devices, expect, test, type Page } from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';

test('closes both participants, rejects old access, and purges incident caches', async ({
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'This lifecycle uses Chromium.');
  test.setTimeout(120_000);

  const operatorContext = await browser.newContext(devices['Desktop Chrome']);
  const firstParticipantContext = await browser.newContext(devices['Desktop Chrome']);
  const secondParticipantContext = await browser.newContext(devices['Desktop Chrome']);
  const staleInviteContext = await browser.newContext(devices['Desktop Chrome']);
  const operatorPage = await operatorContext.newPage();
  const firstParticipantPage = await firstParticipantContext.newPage();
  const secondParticipantPage = await secondParticipantContext.newPage();
  const staleInvitePage = await staleInviteContext.newPage();
  const serverURL = process.env.E2E_SERVER_URL ?? 'http://127.0.0.1:3001';

  try {
    const { incidentId, inviteUrl } = await createIncidentAsOperator(operatorPage);
    await operatorPage.goto(`/ops/incidents/${incidentId}`);
    await joinParticipant(firstParticipantPage, inviteUrl, 'Responder One');
    await joinParticipant(secondParticipantPage, inviteUrl, 'Responder Two');
    await expect(firstParticipantPage.locator('.map-canvas')).toBeVisible();
    await expect(secondParticipantPage.locator('.map-canvas')).toBeVisible();
    await expect(operatorPage.locator('.people-roster')).toContainText('Responder One');
    await expect(operatorPage.locator('.people-roster')).toContainText('Responder Two');

    const firstSessionToken = await readSessionToken(firstParticipantPage, incidentId);
    const secondSessionToken = await readSessionToken(secondParticipantPage, incidentId);
    await operatorPage.getByRole('button', { name: 'End incident' }).click();
    await operatorPage.getByLabel('Type END to confirm').fill('END');
    const endStartedAt = Date.now();
    await operatorPage
      .locator('.command-dialog')
      .getByRole('button', { name: 'End incident' })
      .click();

    await Promise.all([
      expect(firstParticipantPage.locator('.incident-closed-screen')).toBeVisible({
        timeout: 2_000,
      }),
      expect(secondParticipantPage.locator('.incident-closed-screen')).toBeVisible({
        timeout: 2_000,
      }),
    ]);
    expect(Date.now() - endStartedAt).toBeLessThan(2_000);
    for (const page of [firstParticipantPage, secondParticipantPage]) {
      await expect(page.locator('.map-canvas')).toHaveCount(0);
      const storeKeys = await page.evaluate(() => {
        const store: unknown = Reflect.get(window, '__incidentStore');
        return typeof store === 'object' && store !== null ? Object.keys(store) : [];
      });
      expect(storeKeys).toEqual([]);
    }

    const stateResponsePromise = firstParticipantPage.waitForResponse(
      (response) =>
        response.url().includes(`/api/incidents/${incidentId}/state`) &&
        response.request().method() === 'GET',
    );
    const stateStatus = await firstParticipantPage.evaluate(
      async ({ apiURL, id, sessionToken }) => {
        const response = await fetch(`${apiURL}/api/incidents/${id}/state`, {
          cache: 'no-store',
          headers: { authorization: `Bearer ${sessionToken}` },
        });
        return response.status;
      },
      { apiURL: serverURL, id: incidentId, sessionToken: firstSessionToken },
    );
    const stateResponse = await stateResponsePromise;
    expect(stateStatus).toBe(410);
    expect(stateResponse.status()).toBe(410);

    const apiRequestsAfterReload: string[] = [];
    firstParticipantPage.on('request', (request) => {
      if (request.url().includes('/api/')) apiRequestsAfterReload.push(request.url());
    });
    await firstParticipantPage.reload();
    await expect(firstParticipantPage.locator('.incident-closed-screen')).toBeVisible();
    expect(apiRequestsAfterReload).toEqual([]);

    await expect
      .poll(() => inspectIncidentStorage(firstParticipantPage, incidentId))
      .toEqual({ indexedDB: [], cacheStorage: [] });

    const reconnect = await attemptSocketReconnect(
      firstParticipantPage,
      serverURL,
      firstSessionToken,
    );
    expect(reconnect.accepted).toBe(false);
    expect(reconnect.message).toMatch(/invalid|inactive/i);

    await staleInvitePage.goto(inviteUrl);
    await expect(staleInvitePage.getByRole('heading', { name: 'Incident closed' })).toBeVisible();
    await expect(staleInvitePage.getByRole('button', { name: 'Join incident' })).toHaveCount(0);

    const stateAfterEnd = await secondParticipantPage.evaluate(
      async ({ apiURL, id, sessionToken }) => {
        const response = await fetch(`${apiURL}/api/incidents/${id}/state`, {
          cache: 'no-store',
          headers: { authorization: `Bearer ${sessionToken}` },
        });
        return response.status;
      },
      { apiURL: serverURL, id: incidentId, sessionToken: secondSessionToken },
    );
    expect(stateAfterEnd).toBe(410);
  } finally {
    await Promise.all([
      operatorContext.close(),
      firstParticipantContext.close(),
      secondParticipantContext.close(),
      staleInviteContext.close(),
    ]);
  }
});

test('handover recipient can manage invites and end while former owner cannot', async ({
  browser,
  request,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'This lifecycle uses Chromium.');
  test.setTimeout(120_000);

  const operatorContext = await browser.newContext(devices['Desktop Chrome']);
  const participantContext = await browser.newContext(devices['Desktop Chrome']);
  const operatorPage = await operatorContext.newPage();
  const participantPage = await participantContext.newPage();
  const serverURL = process.env.E2E_SERVER_URL ?? 'http://127.0.0.1:3001';

  try {
    const { incidentId, inviteUrl } = await createIncidentAsOperator(operatorPage);
    await operatorPage.goto(`/ops/incidents/${incidentId}`);
    await joinParticipant(participantPage, inviteUrl, 'Incoming commander');
    const formerOwnerToken = await readSessionToken(operatorPage, incidentId);
    const participantToken = await readSessionToken(participantPage, incidentId);

    await operatorPage.getByRole('button', { name: 'Hand over command' }).click();
    await operatorPage.getByLabel('Choose the next commander').selectOption({
      label: 'Incoming commander · Management',
    });
    await operatorPage.getByLabel('Handover note').fill('Open issue: confirm the north gate.');
    await operatorPage.getByRole('button', { name: 'Send handover' }).click();
    await expect(
      participantPage.getByText('Command handover awaiting your acceptance'),
    ).toBeVisible();
    await participantPage.getByRole('button', { name: 'Accept command' }).click();
    await expect(participantPage.getByRole('button', { name: 'End incident' })).toBeVisible();

    await participantPage.getByRole('button', { name: 'Invite people' }).click();
    await participantPage.locator('#invite-label').fill('Commander-issued invite');
    await participantPage.getByRole('button', { name: 'Create invite link' }).click();
    await expect(participantPage.locator('#invite-url')).toHaveValue(/\/j\/[A-Za-z0-9_-]{40,}/);
    await participantPage.getByRole('button', { name: 'Close invites' }).click();

    const formerOwnerEnd = await request.post(`${serverURL}/api/incidents/${incidentId}/end`, {
      headers: { authorization: `Bearer ${formerOwnerToken}` },
      data: { confirmation: 'END' },
    });
    expect(formerOwnerEnd.status()).toBe(403);

    await participantPage.getByRole('button', { name: 'End incident' }).click();
    await participantPage.getByLabel('Type END to confirm').fill('END');
    await participantPage
      .locator('.command-dialog')
      .getByRole('button', { name: 'End incident' })
      .click();
    await expect(participantPage.locator('.incident-closed-screen')).toBeVisible();

    const participantStateAfterEnd = await request.get(
      `${serverURL}/api/incidents/${incidentId}/state`,
      { headers: { authorization: `Bearer ${participantToken}` } },
    );
    expect(participantStateAfterEnd.status()).toBe(410);

    await operatorPage.getByRole('link', { name: 'Review' }).click();
    await expect(operatorPage.getByRole('heading', { name: 'Incident timeline' })).toBeVisible();
    await expect(operatorPage.locator('.review-timeline')).toContainText('Handover Note');
    await expect(operatorPage.locator('.review-timeline')).toContainText('Ownership Transferred');
    await expect(operatorPage.locator('.review-timeline')).toContainText('Incident Ended');
  } finally {
    await Promise.all([operatorContext.close(), participantContext.close()]);
  }
});

async function joinParticipant(page: Page, inviteUrl: string, name: string) {
  await page.goto(inviteUrl);
  await page.getByLabel('Your name').fill(name);
  await page.getByRole('button', { name: 'Management', exact: true }).click();
  await page.getByRole('button', { name: 'Remote (command post / HQ)' }).click();
  await page.getByRole('button', { name: 'Join incident' }).click();
  await page.waitForURL(/\/i\/[^/]+$/);
  await expect(page.getByText('E2E operator incident', { exact: true })).toBeVisible();
  const skipCoach = page.getByRole('button', { name: 'Skip' });
  if (await skipCoach.isVisible().catch(() => false)) await skipCoach.click();
}

async function readSessionToken(page: Page, incidentId: string) {
  const token = await page.evaluate(
    (key) => window.sessionStorage.getItem(key) ?? window.localStorage.getItem(key),
    `incident-session:${incidentId}`,
  );
  expect(token).toBeTruthy();
  return token!;
}

async function inspectIncidentStorage(page: Page, incidentId: string) {
  return page.evaluate(async (id) => {
    const indexedDBResidue: string[] = [];
    const databases = await indexedDB.databases();
    for (const info of databases) {
      if (!info.name) continue;
      if (info.name.includes(id)) {
        indexedDBResidue.push(info.name);
        continue;
      }
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(info.name!);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        for (const storeName of Array.from(database.objectStoreNames)) {
          const transaction = database.transaction(storeName, 'readonly');
          const store = transaction.objectStore(storeName);
          const [keys, values] = await Promise.all([
            new Promise<IDBValidKey[]>((resolve, reject) => {
              const request = store.getAllKeys();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            }),
            new Promise<unknown[]>((resolve, reject) => {
              const request = store.getAll();
              request.onsuccess = () => resolve(request.result);
              request.onerror = () => reject(request.error);
            }),
          ]);
          if (
            keys.some((key) => JSON.stringify(key).includes(id)) ||
            values.some((value) => JSON.stringify(value).includes(id))
          ) {
            indexedDBResidue.push(`${info.name}/${storeName}`);
          }
        }
      } finally {
        database.close();
      }
    }

    const cacheStorageResidue: string[] = [];
    for (const cacheName of await caches.keys()) {
      if (cacheName.includes(id)) {
        cacheStorageResidue.push(cacheName);
        continue;
      }
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      if (requests.some((request) => request.url.includes(id))) {
        cacheStorageResidue.push(cacheName);
      }
    }
    return { indexedDB: indexedDBResidue, cacheStorage: cacheStorageResidue };
  }, incidentId);
}

async function attemptSocketReconnect(page: Page, serverURL: string, sessionToken: string) {
  return page.evaluate(
    ({ apiURL, token }) =>
      new Promise<{ accepted: boolean; message: string }>((resolve, reject) => {
        const socketURL = new URL('/socket.io/', apiURL);
        socketURL.protocol = socketURL.protocol === 'https:' ? 'wss:' : 'ws:';
        socketURL.searchParams.set('EIO', '4');
        socketURL.searchParams.set('transport', 'websocket');
        const socket = new WebSocket(socketURL);
        const timeout = window.setTimeout(() => {
          socket.close();
          reject(new Error('Socket authentication did not return a result.'));
        }, 5_000);
        socket.onmessage = (event) => {
          const packet = String(event.data);
          if (packet.startsWith('0')) {
            socket.send(`40${JSON.stringify({ sessionToken: token })}`);
          } else if (packet.startsWith('40')) {
            window.clearTimeout(timeout);
            socket.close();
            resolve({ accepted: true, message: packet });
          } else if (packet.startsWith('44')) {
            window.clearTimeout(timeout);
            socket.close();
            resolve({ accepted: false, message: packet });
          } else if (packet === '2') {
            socket.send('3');
          }
        };
        socket.onerror = () => {
          window.clearTimeout(timeout);
          reject(new Error('Socket transport failed before authentication response.'));
        };
      }),
    { apiURL: serverURL, token: sessionToken },
  );
}
