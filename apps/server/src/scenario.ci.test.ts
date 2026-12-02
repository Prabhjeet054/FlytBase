import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IncidentEvent } from '@lir/shared';
import { DRONE_PROFILES } from '../../simulator/src/profiles.js';
import { WATER_SENSOR_ID, createLiveHost } from '../../simulator/src/scenario/host.js';
import { runScenario } from '../../simulator/src/scenario/runner.js';
import { chemicalFire } from '../../simulator/src/scenario/scenarios/chemical-fire.js';
import { floodEstate } from '../../simulator/src/scenario/scenarios/flood-estate.js';
import { parkSearch } from '../../simulator/src/scenario/scenarios/park-search.js';
import type { Scenario } from '../../simulator/src/scenario/types.js';
import { DroneSimulatorService } from '../../simulator/src/csiClient.js';
import { fieldLists, renderFleet } from '../../web/src/test/renderFleet.js';
import { RealtimeClient, realtimeStore } from '../../web/src/realtime/index.js';
import { buildApp, type BuiltApp } from './app.js';
import type { Config } from './config.js';
import { EventStore } from './events/eventStore.js';

const execFileAsync = promisify(execFile);
const serverRoot = fileURLToPath(new URL('..', import.meta.url));
const SPEED = 20;
const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:5432/live_incident';
const M30T = DRONE_PROFILES[0]!.droneId;
const M3TD = DRONE_PROFILES[1]!.droneId;

const summary: Array<Record<string, string>> = [];
const crashes: unknown[] = [];

function baseDatabaseUrl(): string {
  const raw = process.env.DATABASE_URL ?? readEnvUrl() ?? LOCAL_DATABASE_URL;
  const url = new URL(raw);
  url.searchParams.delete('schema');
  url.searchParams.delete('connection_limit');
  url.searchParams.delete('pool_timeout');
  return url.toString();
}

function readEnvUrl(): string | undefined {
  try {
    const envFile = readFileSync(new URL('../../../.env', import.meta.url), 'utf8');
    return envFile
      .split('\n')
      .find((entry) => entry.startsWith('DATABASE_URL='))
      ?.slice('DATABASE_URL='.length)
      .trim();
  } catch {
    return undefined;
  }
}

function dataOf(event: IncidentEvent): Record<string, unknown> {
  return event.payload as unknown as Record<string, unknown>;
}

describe('headless scenario runs', () => {
  const schema = `scn_${randomUUID().replace(/-/g, '')}`;
  const databaseUrl = new URL(baseDatabaseUrl());
  databaseUrl.searchParams.set('schema', schema);
  let admin: PrismaClient | undefined;
  let prisma: PrismaClient;
  let built: BuiltApp;
  let baseUrl = '';
  let events: EventStore;
  let ownerCookie = '';

  beforeAll(async () => {
    process.on('unhandledRejection', (error) => {
      crashes.push(error);
    });
    const adminUrl = new URL(baseDatabaseUrl());
    adminUrl.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
    await admin.$executeRawUnsafe(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    await execFileAsync(
      fileURLToPath(new URL('../node_modules/.bin/prisma', import.meta.url)),
      ['migrate', 'deploy'],
      { cwd: serverRoot, env: { ...process.env, DATABASE_URL: databaseUrl.toString() } },
    );
    prisma = new PrismaClient({ datasources: { db: { url: databaseUrl.toString() } } });
    events = new EventStore(prisma);
    const config: Config = {
      DATABASE_URL: databaseUrl.toString(),
      PUBLIC_BASE_URL: 'http://localhost:5173',
      OPERATOR_PASSCODE: 'scenario-passcode',
      SIM_API_KEY: 'scenario-sim-key',
      SESSION_SECRET: 'scenario-session-secret',
      UPLOAD_DIR: './data/uploads',
      PORT: 0,
      HOST: '127.0.0.1',
    };
    built = await buildApp({ config, prisma, eventStore: events });
    baseUrl = await built.app.listen({ port: 0, host: '127.0.0.1' });
    const login = await built.app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: 'scenario-passcode' },
    });
    expect(login.statusCode).toBe(200);
    const setCookie = login.headers['set-cookie'];
    ownerCookie = (Array.isArray(setCookie) ? setCookie[0] : setCookie)?.split(';')[0] ?? '';
  }, 60_000);

  afterAll(async () => {
    console.log('\nScenario summary');
    console.table(summary);
    await built?.app.close();
    await prisma?.$disconnect();
    if (admin) {
      await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await admin.$disconnect();
    }
  });

  it('runs chemical-fire at speed 20', async () => {
    const incident = await openIncident('Chemical fire', 'fire', 'chemical-site', 37.4, -121.9);
    const started = await play(chemicalFire, incident, [M30T, M3TD]);
    const log = await events.list(incident.id, { limit: 8000 });
    const names = log.filter((event) => event.type === 'drone.event').map((event) => String(dataOf(event).name));
    const hotspots = log.filter(
      (event) => event.type === 'drone.event' && String(dataOf(event).detail ?? '').startsWith('hotspot'),
    );
    const person = log.find(
      (event) => event.type === 'drone.event' && String(dataOf(event).detail ?? '').startsWith('person'),
    );
    const drones = new Set(
      log.filter((event) => event.type === 'drone.registered').map((event) => String(dataOf(event).id)),
    );
    const bots = await prisma.participant.count({ where: { incidentId: incident.id, role: 'field' } });
    expect(drones.size).toBe(2);
    expect(hotspots.length).toBeGreaterThanOrEqual(2);
    expect(person).toBeTruthy();
    expect(Math.abs(person!.recordedAt - started - (6 * 60_000) / SPEED)).toBeLessThanOrEqual(2_000);
    expect(names.filter((name) => name === 'rth_started')).toHaveLength(1);
    expect(names.filter((name) => name === 'link_lost')).toHaveLength(1);
    expect(names.filter((name) => name === 'link_restored')).toHaveLength(1);
    expect(bots).toBe(6);
    expect(crashes).toEqual([]);
    summary.push({
      scenario: 'chemical-fire',
      status: 'pass',
      drones: '2',
      bots: '6',
      notes: 'fire detections, person ±2s, 1 RTH, link loss + recovery',
    });
  }, 200_000);

  it('runs park-search at speed 20', async () => {
    const incident = await openIncident('Park search', 'search', 'park', 37.421, -121.92);
    await play(parkSearch, incident, [M30T]);
    const bots = await prisma.participant.count({ where: { incidentId: incident.id, role: 'field' } });
    const volunteer = await prisma.participant.findFirst({
      where: { incidentId: incident.id, displayName: 'Volunteer 4' },
    });
    const log = await events.list(incident.id, { limit: 8000, types: ['position.sampled'] });
    const track = log.filter((event) => dataOf(event).participantId === volunteer?.id);
    expect(bots).toBe(12);
    expect(stationarySimMs(track)).toBeGreaterThan(10 * 60_000);
    expect(crashes).toEqual([]);
    summary.push({
      scenario: 'park-search',
      status: 'pass',
      drones: '1',
      bots: '12',
      notes: 'one volunteer stationary >10 min simulated',
    });
  }, 160_000);

  it('runs flood-estate at speed 20', async () => {
    const incident = await openIncident('Estate flood', 'flood', 'industrial-estate', 37.39, -121.88);
    const client = new RealtimeClient({
      incidentId: incident.id,
      sessionToken: incident.token,
      url: baseUrl,
      store: realtimeStore,
    });
    realtimeStore.getState().reset(incident.id);
    await client.connect();
    await play(floodEstate, incident, [M30T, WATER_SENSOR_ID]);
    const log = await events.list(incident.id, { limit: 8000, types: ['drone.telemetry.sampled'] });
    const levels = log.flatMap((event) => {
      const fields = dataOf(event).fields as Record<string, { value?: unknown }> | undefined;
      const reading = fields?.water_level_cm?.value;
      return dataOf(event).droneId === WATER_SENSOR_ID && typeof reading === 'number' ? [reading] : [];
    });
    const rising = levels.filter((value, index) => index === 0 || value !== levels[index - 1]);
    expect(rising.length).toBeGreaterThanOrEqual(2);
    expect(rising.every((value, index) => index === 0 || value > rising[index - 1]!)).toBe(true);
    installDom();
    const view = renderFleet(incident.id, incident.token, [
      {
        id: WATER_SENSOR_ID,
        name: 'Substation sensor',
        model: 'Tether Drone T1',
        source: 'sim',
        capabilities: ['video.rgb'],
        status: 'connected',
        lastTelemetryAt: Date.now(),
        attachedAt: Date.now(),
      },
    ]);
    const shown = fieldLists(view.container).flat();
    expect(shown).toContain('water_level_cm');
    expect(DRONE_PROFILES[2]!.fieldKeys).not.toContain('water_level_cm');
    view.unmount();
    client.disconnect();
    expect(crashes).toEqual([]);
    summary.push({
      scenario: 'flood-estate',
      status: 'pass',
      drones: '2',
      bots: '2',
      notes: `water_level_cm ${rising.join('→')} shown on the drone panel`,
    });
  }, 140_000);

  async function openIncident(title: string, type: string, siteId: string, lat: number, lng: number) {
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie: ownerCookie },
      payload: { title, type, location: { lat, lng }, siteId },
    });
    expect(created.statusCode).toBe(201);
    const body = created.json<{ incident: { id: string }; ownerSessionToken: string }>();
    const invite = await built.app.inject({
      method: 'POST',
      url: `/api/incidents/${body.incident.id}/invites`,
      headers: { authorization: `Bearer ${body.ownerSessionToken}` },
      payload: { label: title, maxUses: 30 },
    });
    expect(invite.statusCode).toBe(201);
    const token = new URL(invite.json<{ url: string }>().url).pathname.split('/').pop();
    return { id: body.incident.id, token: body.ownerSessionToken, inviteUrl: `${baseUrl}/j/${token}` };
  }

  async function play(scenario: Scenario, incident: { id: string; token: string; inviteUrl: string }, droneIds: string[]) {
    const service = new DroneSimulatorService({
      csiUrl: `${baseUrl.replace(/^http/, 'ws')}/csi`,
      simApiKey: 'scenario-sim-key',
      profiles: [],
      telemetryHz: 5,
      videoHz: 0,
      autoConnect: true,
      autoStartTimers: true,
    });
    const deadline = Date.now() + 8_000;
    while (!service.getStatus().connected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    expect(service.getStatus().connected).toBe(true);
    const attached = new Set<string>();
    const attacher = setInterval(() => {
      void (async () => {
        for (const droneId of droneIds) {
          if (attached.has(droneId)) continue;
          const response = await built.app.inject({
            method: 'POST',
            url: `/api/incidents/${incident.id}/drones/${droneId}/attach`,
            headers: { authorization: `Bearer ${incident.token}` },
          });
          if (response.statusCode === 200) attached.add(droneId);
        }
      })();
    }, 200);
    const host = createLiveHost(service, incident.inviteUrl, SPEED);
    const started = Date.now();
    try {
      await runScenario({
        scenario,
        speed: SPEED,
        host,
        outcomesPath: fileURLToPath(
          new URL(`../../simulator/test-output/${scenario.id}-ci-expected.json`, import.meta.url),
        ),
      });
    } finally {
      clearInterval(attacher);
      host.close();
      await service.close();
    }
    return started;
  }
});

function stationarySimMs(track: IncidentEvent[]): number {
  let best = 0;
  let runStart = 0;
  let previous: { lat: number; lng: number } | null = null;
  for (const event of track) {
    const data = dataOf(event);
    const point = { lat: Number(data.lat), lng: Number(data.lng) };
    const same =
      previous !== null && Math.abs(point.lat - previous.lat) < 1e-7 && Math.abs(point.lng - previous.lng) < 1e-7;
    if (!same) runStart = event.recordedAt;
    best = Math.max(best, event.recordedAt - runStart);
    previous = point;
  }
  return best * SPEED;
}

function installDom(): void {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost:5173/' });
  const host = globalThis as typeof globalThis & Record<string, unknown>;
  host.window = dom.window;
  host.document = dom.window.document;
  Object.defineProperty(host, 'navigator', { value: dom.window.navigator, configurable: true });
  host.HTMLElement = dom.window.HTMLElement;
  host.SVGElement = dom.window.SVGElement;
  host.Element = dom.window.Element;
  host.Node = dom.window.Node;
  host.MutationObserver = dom.window.MutationObserver;
  host.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  host.IS_REACT_ACT_ENVIRONMENT = true;
}
