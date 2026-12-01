import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  devices,
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { createIncidentAsOperator } from '../helpers/incident.js';

test('tracks a four-person roster through disconnect, reconnect, team assignment, and leave', async ({
  browser,
  request,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'desktop-chrome',
    'This four-context scenario uses Chromium.',
  );
  test.setTimeout(90_000);

  const contexts: BrowserContext[] = [];
  const serverURL = process.env.E2E_SERVER_URL ?? 'http://127.0.0.1:3001';

  const createContext = async (
    options: Parameters<Browser['newContext']>[0],
  ): Promise<BrowserContext> => {
    const context = await browser.newContext(options);
    contexts.push(context);
    return context;
  };

  try {
    const ownerContext = await createContext(devices['Desktop Chrome']);
    const ownerPage = await ownerContext.newPage();
    const { incidentId, inviteUrl } = await createIncidentAsOperator(ownerPage);
    await ownerPage.goto(`/ops/incidents/${incidentId}`);
    await expect(ownerPage.locator('.roster-person-row')).toHaveCount(1);

    const phoneOneContext = await createContext(devices['Pixel 7']);
    const phoneTwoContext = await createContext(devices['Pixel 7']);
    const remoteContext = await createContext(devices['Desktop Chrome']);
    await joinParticipant(phoneOneContext, inviteUrl, {
      name: 'Fire Lead',
      organization: 'Fire',
      role: 'field',
    });
    const phoneTwoPage = await joinParticipant(phoneTwoContext, inviteUrl, {
      name: 'Police Lead',
      organization: 'Police',
      role: 'field',
    });
    const remotePage = await joinParticipant(remoteContext, inviteUrl, {
      name: 'Utility Desk',
      organization: 'Utility',
      role: 'remote',
    });

    await expect(ownerPage.locator('.roster-person-row')).toHaveCount(4);
    await expect(ownerPage.getByRole('heading', { name: 'Cockpit' })).toBeVisible();
    await expect(ownerPage.getByRole('heading', { name: 'Fire' })).toBeVisible();
    await expect(ownerPage.getByRole('heading', { name: 'Police' })).toBeVisible();
    await expect(ownerPage.getByRole('heading', { name: 'Utility' })).toBeVisible();
    await expectRosterRole(ownerPage, 'Operator', 'Owner');
    await expectRosterRole(ownerPage, 'Fire Lead', 'Field');
    await expectRosterRole(ownerPage, 'Police Lead', 'Field');
    await expectRosterRole(ownerPage, 'Utility Desk', 'Remote');
    await expectLive(ownerPage, 'Fire Lead');
    await expectLive(ownerPage, 'Police Lead');
    await expectLive(ownerPage, 'Utility Desk');

    const ownerToken = await getSessionToken(ownerPage, incidentId, 'sessionStorage');
    const policeSessionToken = await getSessionToken(phoneTwoPage, incidentId, 'localStorage');
    const beforeDisconnect = await getIncidentState(request, serverURL, incidentId, ownerToken);
    const fireParticipantId = participantIdByName(beforeDisconnect, 'Fire Lead');
    const policeParticipantId = participantIdByName(beforeDisconnect, 'Police Lead');

    await ownerPage.locator('.roster-create-team').click();
    await ownerPage.getByLabel('New team name').fill('Crew 1');
    await ownerPage.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(ownerPage.getByText('Crew 1: 0/0 live')).toBeVisible();
    await assignTeam(ownerPage, 'Fire Lead', 'Crew 1');
    await assignTeam(ownerPage, 'Utility Desk', 'Crew 1');
    await expect(ownerPage.getByText('Crew 1: 2/2 live')).toBeVisible();

    const phoneOneStorage = await phoneOneContext.storageState();
    const disconnectStartedAt = Date.now();
    await phoneOneContext.close();
    contexts.splice(contexts.indexOf(phoneOneContext), 1);
    const fireRow = rosterRow(ownerPage, 'Fire Lead');
    await expect(fireRow.locator('.freshness')).toHaveText('Disconnected', { timeout: 20_000 });
    await expect(fireRow).toHaveClass(/person-row-disconnected/);
    await expect(ownerPage.getByText('Crew 1: 1/2 live')).toBeVisible();
    await pageWait(Math.max(0, disconnectStartedAt + 16_000 - Date.now()));

    const reconnectedContext = await createContext({
      ...devices['Pixel 7'],
      storageState: phoneOneStorage,
    });
    const reconnectedPage = await reconnectedContext.newPage();
    await reconnectedPage.goto(`/i/${incidentId}`);
    await expect(reconnectedPage.getByText('E2E operator incident', { exact: true })).toBeVisible();
    await expectLive(ownerPage, 'Fire Lead');
    await expect(ownerPage.getByText('Crew 1: 2/2 live')).toBeVisible();
    const afterReconnect = await getIncidentState(request, serverURL, incidentId, ownerToken);
    expect(participantIdByName(afterReconnect, 'Fire Lead')).toBe(fireParticipantId);

    await openPeopleTab(phoneTwoPage);
    const policeActions = phoneTwoPage
      .locator('.bottom-sheet')
      .locator('summary.person-action-trigger[aria-label="Actions for Police Lead"]');
    await policeActions.scrollIntoViewIfNeeded();
    await policeActions.click({ timeout: 5_000 });
    const leaveConfirmation = phoneTwoPage.waitForEvent('dialog').then((dialog) => dialog.accept());
    await phoneTwoPage.getByRole('button', { name: 'Leave incident' }).click();
    await leaveConfirmation;
    await expect(phoneTwoPage).toHaveURL(/\/$/);

    await openPeopleTab(reconnectedPage);
    await Promise.all([
      expectLeft(ownerPage, 'Police Lead'),
      expectLeft(remotePage, 'Police Lead'),
      expectLeft(reconnectedPage, 'Police Lead'),
    ]);

    const revokedSessionResponse = await request.get(
      `${serverURL}/api/incidents/${incidentId}/state`,
      { headers: { authorization: `Bearer ${policeSessionToken}` } },
    );
    expect(revokedSessionResponse.status()).toBe(401);

    const events = readIncidentEvents(incidentId);
    const joinedFire = findParticipantEvent(events, 'participant.joined', fireParticipantId);
    const disconnectedFire = findParticipantEvent(
      events,
      'participant.disconnected',
      fireParticipantId,
    );
    const reconnectedFire = events.find(
      (event) =>
        event.type === 'participant.connected' &&
        payloadParticipantId(event.payload) === fireParticipantId &&
        event.seq > (disconnectedFire?.seq ?? Number.MAX_SAFE_INTEGER),
    );
    const joinedPolice = findParticipantEvent(events, 'participant.joined', policeParticipantId);
    const leftPolice = findParticipantEvent(events, 'participant.left', policeParticipantId);

    expect(joinedFire).toBeDefined();
    expect(disconnectedFire).toBeDefined();
    expect(reconnectedFire).toBeDefined();
    expect(leftPolice).toBeDefined();
    expect(joinedFire!.seq).toBeLessThan(disconnectedFire!.seq);
    expect(disconnectedFire!.seq).toBeLessThan(reconnectedFire!.seq);
    expect(joinedPolice!.seq).toBeLessThan(leftPolice!.seq);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

async function joinParticipant(
  context: BrowserContext,
  inviteUrl: string,
  participant: { name: string; organization: string; role: 'field' | 'remote' },
): Promise<Page> {
  const page = await context.newPage();
  await page.goto(inviteUrl);
  await page.getByLabel('Your name').fill(participant.name);
  await page.getByRole('button', { name: participant.organization, exact: true }).click();
  await page
    .getByRole('button', {
      name: participant.role === 'remote' ? 'Remote (command post / HQ)' : 'On scene (phone)',
    })
    .click();
  await page.getByRole('button', { name: 'Join incident' }).click();
  await page.waitForURL(/\/i\/[^/]+$/);
  await expect(page.getByText('E2E operator incident', { exact: true })).toBeVisible();
  await page
    .getByRole('dialog', { name: 'Quick map guide' })
    .getByRole('button', { name: 'Skip' })
    .click();
  const notNow = page.getByRole('button', { name: 'Not now' });
  await expect(notNow).toBeVisible();
  await notNow.click();
  return page;
}

async function openPeopleTab(page: Page) {
  await page.getByRole('tab', { name: 'People' }).click();
  const sheetHandle = page
    .locator('.bottom-sheet')
    .getByRole('button', { name: 'Change panel height' });
  if (await sheetHandle.count()) await sheetHandle.click();
}

async function pageWait(ms: number) {
  if (ms > 0) await new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

function rosterRow(page: Page, name: string) {
  return rosterRoot(page)
    .locator('.roster-person-row')
    .filter({
      has: page.locator('.roster-person-copy > strong', { hasText: name }),
    });
}

function rosterRoot(page: Page) {
  return (page.viewportSize()?.width ?? 1280) < 768 ? page.locator('.bottom-sheet') : page;
}

async function expectRosterRole(page: Page, name: string, role: string) {
  await expect(rosterRow(page, name).locator('.role-badge')).toHaveText(role);
}

async function expectLive(page: Page, name: string) {
  await expect(rosterRow(page, name).locator('.freshness')).toHaveText('Live', {
    timeout: 10_000,
  });
}

async function expectLeft(page: Page, name: string) {
  const row = rosterRoot(page)
    .locator('.roster-left-group .roster-person-row')
    .filter({ hasText: name });
  await Promise.all([
    expect(row).toContainText('Left at', { timeout: 3_000 }),
    expect(row.locator('.freshness')).toHaveText('Disconnected', { timeout: 3_000 }),
  ]);
}

async function assignTeam(page: Page, name: string, team: string) {
  const row = rosterRow(page, name);
  await expect(row).toHaveCount(1);
  await row.locator('summary.person-action-trigger').click();
  await expect(row.locator('.person-action-menu')).toBeVisible();
  await row.locator('.person-action-menu select').nth(1).selectOption(team, { timeout: 5_000 });
  await expect(page.getByText(new RegExp(`${team}: \\d+/\\d+ live`))).toBeVisible();
}

async function getSessionToken(
  page: Page,
  incidentId: string,
  storage: 'sessionStorage' | 'localStorage',
): Promise<string> {
  const token = await page.evaluate(
    ({ incidentId, storage }) => window[storage].getItem(`incident-session:${incidentId}`),
    { incidentId, storage },
  );
  if (!token) throw new Error(`Missing session token for incident ${incidentId}`);
  return token;
}

interface IncidentState {
  participants: Array<{ id: string; displayName: string }>;
}

async function getIncidentState(
  request: APIRequestContext,
  serverURL: string,
  incidentId: string,
  sessionToken: string,
): Promise<IncidentState> {
  const response = await request.get(`${serverURL}/api/incidents/${incidentId}/state`, {
    headers: { authorization: `Bearer ${sessionToken}` },
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as IncidentState;
}

function participantIdByName(state: IncidentState, name: string): string {
  const participant = state.participants.find((item) => item.displayName === name);
  if (!participant) throw new Error(`Participant ${name} is missing from incident state`);
  return participant.id;
}

interface StoredEvent {
  seq: number;
  type: string;
  payload: unknown;
}

function readIncidentEvents(incidentId: string): StoredEvent[] {
  const script = `
    import { PrismaClient } from '@prisma/client';
    const prisma = new PrismaClient();
    void (async () => {
      try {
        const events = await prisma.event.findMany({
          where: { incidentId: process.env.E2E_INCIDENT_ID },
          orderBy: { seq: 'asc' },
          select: { seq: true, type: true, payload: true },
        });
        console.log(JSON.stringify(events));
      } finally {
        await prisma.$disconnect();
      }
    })();
  `;
  const output = execFileSync(
    'pnpm',
    ['--filter', '@lir/server', 'exec', 'tsx', '--eval', script],
    {
      cwd: resolve(process.cwd(), '..'),
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL:
          process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/live_incident',
        E2E_INCIDENT_ID: incidentId,
      },
    },
  );
  return JSON.parse(output.trim()) as StoredEvent[];
}

function findParticipantEvent(events: StoredEvent[], type: string, participantId: string) {
  return events.find(
    (event) => event.type === type && payloadParticipantId(event.payload) === participantId,
  );
}

function payloadParticipantId(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const value = payload as Record<string, unknown>;
  if (typeof value.participantId === 'string') return value.participantId;
  return typeof value.id === 'string' ? value.id : undefined;
}
