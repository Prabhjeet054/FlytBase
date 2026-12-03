import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  devices,
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { setGeo } from './geo.js';

/** Shared multi-person scene helpers for the map, annotation and messaging specs. */

export const SERVER_URL = process.env.E2E_SERVER_URL ?? 'http://127.0.0.1:3001';
export const SITE_CENTRE = { lat: 37.4, lng: -121.9 } as const;
export const TANK_3 = { lat: 37.40027, lng: -121.90032 } as const;
export const BUILDING_C = { lat: 37.39985, lng: -121.90015 } as const;

export type SceneDevice = 'desktop-chrome' | 'pixel-7' | 'iphone-14';
const descriptors = {
  'desktop-chrome': devices['Desktop Chrome'],
  'pixel-7': devices['Pixel 7'],
  'iphone-14': devices['iPhone 14'],
};

export interface Scene {
  incidentId: string;
  inviteUrl: string;
  owner: Page;
  ownerToken: string;
  contexts: BrowserContext[];
  close: () => Promise<void>;
}

export interface Joined {
  page: Page;
  context: BrowserContext;
  token: string;
  participantId: string;
}

export async function createScene(
  browser: Browser,
  options: { title?: string; site?: string; type?: string } = {},
): Promise<Scene> {
  const contexts: BrowserContext[] = [];
  const ownerContext = await browser.newContext(descriptors['desktop-chrome']);
  contexts.push(ownerContext);
  const owner = await ownerContext.newPage();
  await owner.goto('/ops');
  await owner
    .getByLabel('Operator passcode')
    .fill(process.env.E2E_OPERATOR_PASSCODE ?? 'e2e-operator-passcode');
  await owner.getByRole('button', { name: 'Continue' }).click();
  await owner.getByRole('heading', { name: 'Operator console' }).waitFor();
  await owner.getByRole('button', { name: 'Start incident' }).first().click();
  await owner.getByLabel('Incident title').fill(options.title ?? 'E2E scene');
  await owner.getByLabel(/Reference site/).selectOption(options.site ?? 'chemical-site');
  await owner
    .locator('.incident-create-card')
    .getByRole('button', { name: 'Start incident' })
    .click();
  await owner.waitForURL(/\/ops\/incidents\/[^/]+$/);
  const incidentId = new URL(owner.url()).pathname.split('/').at(-1);
  if (!incidentId) throw new Error('Incident id missing from the operator URL');

  await owner.getByRole('button', { name: /^Invite( people)?$/ }).click();
  await owner.locator('#invite-label').fill('Field');
  await owner.getByRole('button', { name: 'Create invite link' }).click();
  const published = await owner.locator('#invite-url').inputValue();
  const inviteToken = new URL(published).pathname.split('/').pop();
  const inviteUrl = new URL(
    `/j/${inviteToken}`,
    process.env.BASE_URL ?? 'http://127.0.0.1:4173',
  ).toString();
  await owner.getByRole('button', { name: 'Close invites' }).click();
  const ownerToken = await sessionToken(owner, incidentId);

  return {
    incidentId,
    inviteUrl,
    owner,
    ownerToken,
    contexts,
    close: async () => {
      await Promise.all(contexts.map((context) => context.close().catch(() => undefined)));
    },
  };
}

export async function joinScene(
  browser: Browser,
  scene: Scene,
  person: {
    name: string;
    org?: string;
    role?: 'field' | 'remote';
    team?: string;
    device?: SceneDevice;
    geo?: { lat: number; lng: number };
    shareLocation?: boolean;
    phone?: string;
  },
): Promise<Joined> {
  const context = await browser.newContext(descriptors[person.device ?? 'pixel-7']);
  scene.contexts.push(context);
  if (person.geo) await setGeo(context, person.geo.lat, person.geo.lng);
  const page = await context.newPage();
  await page.goto(scene.inviteUrl);
  await page.getByLabel('Your name').fill(person.name);
  if (person.org) {
    const chip = page.getByRole('button', { name: person.org, exact: true });
    if (await chip.count()) await chip.click();
    else await page.locator('#responder-organization').fill(person.org);
  }
  await page
    .getByRole('button', {
      name: person.role === 'remote' ? 'Remote (command post / HQ)' : 'On scene (phone)',
    })
    .click();
  if (person.team) await page.locator('#responder-team').fill(person.team);
  if (person.phone) await page.locator('#responder-phone').fill(person.phone);
  await page.getByRole('button', { name: 'Join incident' }).click();
  await page.waitForURL(/\/i\/[^/]+$/);
  await dismissCoach(page);
  if (person.shareLocation) {
    await page.getByRole('button', { name: 'Share location' }).click();
  } else {
    const notNow = page.getByRole('button', { name: 'Not now' });
    if (await notNow.isVisible({ timeout: 4_000 }).catch(() => false)) await notNow.click();
  }
  const token = await sessionToken(page, scene.incidentId);
  const participantId = await selfParticipantId(page.request, scene.incidentId, token);
  return { page, context, token, participantId };
}

export async function dismissCoach(page: Page): Promise<void> {
  const coach = page.getByRole('dialog', { name: 'Quick map guide' });
  if (await coach.isVisible({ timeout: 15_000 }).catch(() => false)) {
    await coach.getByRole('button', { name: 'Skip' }).click();
  }
}

export async function sessionToken(page: Page, incidentId: string): Promise<string> {
  const token = await page.evaluate(
    (id) =>
      window.sessionStorage.getItem(`incident-session:${id}`) ??
      window.localStorage.getItem(`incident-session:${id}`),
    incidentId,
  );
  if (!token) throw new Error(`Missing session token for incident ${incidentId}`);
  return token;
}

export interface StateParticipant {
  id: string;
  displayName: string;
  role: string;
  isSelf: boolean;
  position: { lat: number; lng: number; source: string; recordedAt: number } | null;
}

export async function incidentState(
  request: APIRequestContext,
  incidentId: string,
  token: string,
): Promise<{ participants: StateParticipant[] }> {
  const response = await request.get(`${SERVER_URL}/api/incidents/${incidentId}/state`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as { participants: StateParticipant[] };
}

export async function selfParticipantId(
  request: APIRequestContext,
  incidentId: string,
  token: string,
): Promise<string> {
  const state = await incidentState(request, incidentId, token);
  const self = state.participants.find((participant) => participant.isSelf);
  if (!self) throw new Error('Self participant missing from incident state');
  return self.id;
}

export interface MapPerson {
  participantId: string;
  lat: number;
  lng: number;
  [key: string]: unknown;
}

/** Read a person's marker as rendered by the map's people source. */
export async function personOnMap(page: Page, participantId: string): Promise<MapPerson | null> {
  return page.evaluate((id) => {
    type Feature = {
      geometry: { type: string; coordinates: [number, number] };
      properties: Record<string, unknown>;
    };
    const canvas = document.querySelector('.incident-map-canvas') as
      | (HTMLElement & { map?: { querySourceFeatures: (source: string) => Feature[] } })
      | null;
    const features = canvas?.map?.querySourceFeatures('people') ?? [];
    const found = features.find((feature) => feature.properties.participantId === id);
    if (!found) return null;
    return {
      ...found.properties,
      participantId: id,
      lng: found.geometry.coordinates[0],
      lat: found.geometry.coordinates[1],
    };
  }, participantId);
}

export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Offset a point by metres north and east. */
export function offsetM(
  origin: { lat: number; lng: number },
  northM: number,
  eastM: number,
): { lat: number; lng: number } {
  return {
    lat: origin.lat + northM / 111_320,
    lng: origin.lng + eastM / (111_320 * Math.cos((origin.lat * Math.PI) / 180)),
  };
}

/** Run a Prisma query script against the e2e database and parse its JSON output. */
export function dbQuery<T>(body: string, env: Record<string, string> = {}): T {
  const script = `
    import { PrismaClient } from '@prisma/client';
    const prisma = new PrismaClient();
    void (async () => {
      try {
        const result = await (async () => { ${body} })();
        console.log(JSON.stringify(result, (_key, value) =>
          typeof value === 'bigint' ? Number(value) : value));
      } finally {
        await prisma.$disconnect();
      }
    })();
  `;
  const output = execFileSync('pnpm', ['--filter', '@lir/server', 'exec', 'tsx', '--eval', script], {
    cwd: resolve(process.cwd(), '..'),
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL:
        process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/live_incident',
      ...env,
    },
  });
  const lines = output.trim().split('\n');
  return JSON.parse(lines[lines.length - 1] ?? 'null') as T;
}

export interface StoredEvent {
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: number;
  recordedAt: number;
}

export function incidentEvents(incidentId: string): StoredEvent[] {
  return dbQuery<StoredEvent[]>(
    `return prisma.event.findMany({
      where: { incidentId: process.env.E2E_INCIDENT_ID },
      orderBy: { seq: 'asc' },
      select: { seq: true, type: true, payload: true, occurredAt: true, recordedAt: true },
    });`,
    { E2E_INCIDENT_ID: incidentId },
  );
}

export function positionSamples(
  incidentId: string,
  participantId: string,
): Array<{ lat: number; lng: number; capturedAt: number; receivedAt: number; queued: boolean }> {
  return dbQuery(
    `return prisma.positionSample.findMany({
      where: { incidentId: process.env.E2E_INCIDENT_ID, subjectId: process.env.E2E_SUBJECT_ID },
      orderBy: { receivedAt: 'asc' },
      select: { lat: true, lng: true, capturedAt: true, receivedAt: true, queued: true },
    });`,
    { E2E_INCIDENT_ID: incidentId, E2E_SUBJECT_ID: participantId },
  );
}

export async function wait(ms: number): Promise<void> {
  if (ms > 0) await new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

/** Make the page report itself hidden or visible, as a backgrounded phone browser would. */
export async function setPageVisibility(page: Page, state: 'visible' | 'hidden'): Promise<void> {
  await page.evaluate((next) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next });
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => next === 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

type MapCanvas = HTMLElement & {
  map?: {
    project: (lngLat: [number, number]) => { x: number; y: number };
    querySourceFeatures: (source: string) => Array<{
      geometry: { type: string; coordinates: unknown };
      properties: Record<string, unknown>;
    }>;
    jumpTo: (options: { center?: [number, number]; zoom?: number }) => void;
  };
};

/** Click (or right-click) the map at a geographic point. */
export async function clickMapAt(
  page: Page,
  point: { lat: number; lng: number },
  options: { button?: 'left' | 'right' } = {},
): Promise<void> {
  const canvas = page.locator('.incident-map-canvas');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('Map has no size');
  const pixel = await page.evaluate((target) => {
    const element = document.querySelector('.incident-map-canvas') as MapCanvas | null;
    return element?.map?.project([target.lng, target.lat]) ?? null;
  }, point);
  if (!pixel) throw new Error('Could not project the point onto the map');
  await page.mouse.click(box.x + pixel.x, box.y + pixel.y, options);
}

/** Centre the map on a point at a zoom level. */
export async function centreMap(page: Page, point: { lat: number; lng: number }, zoom = 18) {
  await page.evaluate(
    ({ point, zoom }) => {
      const element = document.querySelector('.incident-map-canvas') as MapCanvas | null;
      element?.map?.jumpTo({ center: [point.lng, point.lat], zoom });
    },
    { point, zoom },
  );
  await wait(600);
}

/** Feature properties in a map source (unique by annotation id when present). */
export async function sourceProperties(page: Page, source: string) {
  return page.evaluate((id) => {
    const element = document.querySelector('.incident-map-canvas') as MapCanvas | null;
    const seen = new Set<string>();
    return (element?.map?.querySourceFeatures(id) ?? [])
      .map((feature) => feature.properties)
      .filter((properties) => {
        const key = String(properties.annotationId ?? JSON.stringify(properties));
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }, source);
}

/**
 * Rebuild incident state as it was at `upToRecordedAt` with the shared reducer
 * (buildState), from the events the API serves. Returns annotation statuses by id.
 */
export async function annotationStatusesAt(
  incidentId: string,
  token: string,
  upToRecordedAt?: number,
): Promise<Record<string, string>> {
  const response = await fetch(`${SERVER_URL}/api/incidents/${incidentId}/events`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const { events } = (await response.json()) as { events: unknown[] };
  const file = resolve(tmpdir(), `lir-events-${incidentId}.json`);
  writeFileSync(file, JSON.stringify(events));
  return dbQuery<Record<string, string>>(
    `const { buildState } = await import('@lir/shared');
     const { readFileSync } = await import('node:fs');
     const events = JSON.parse(readFileSync(process.env.E2E_EVENTS_FILE, 'utf8'));
     const at = process.env.E2E_UP_TO ? Number(process.env.E2E_UP_TO) : undefined;
     const state = buildState(events, at);
     return Object.fromEntries(
       Object.values(state.annotations).map((annotation) => [annotation.id, annotation.status]),
     );`,
    {
      E2E_EVENTS_FILE: file,
      ...(upToRecordedAt !== undefined ? { E2E_UP_TO: String(upToRecordedAt) } : {}),
    },
  );
}
