import {
  csiSimToServerMessageSchema,
  decodeCsiVideoFrame,
  encodeCsiVideoFrame,
  haversineMeters,
} from '@lir/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type RawData } from 'ws';
import { startCockpitServer, type CockpitServerHandle } from './cockpitServer.js';
import { DroneSimulatorService } from './csiClient.js';
import { SimulatedDrone } from './droneModel.js';
import { CHEMICAL_SITE_DOCKS, DRONE_PROFILES } from './profiles.js';
import { renderVideoFrame } from './video/renderFrame.js';

async function waitUntil(
  predicate: () => boolean,
  label: string,
  timeoutMs = 6_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

describe('Drone profiles, kinematics, battery & CSI simulator client', () => {
  const activeServices: DroneSimulatorService[] = [];
  const activeCockpits: CockpitServerHandle[] = [];
  const activeWsServers: WebSocketServer[] = [];

  afterEach(async () => {
    while (activeCockpits.length > 0) {
      await activeCockpits.pop()!.close();
    }
    while (activeServices.length > 0) {
      await activeServices.pop()!.close();
    }
    while (activeWsServers.length > 0) {
      await new Promise<void>((resolve) => activeWsServers.pop()!.close(() => resolve()));
    }
  });

  it('defines 3 distinct model profiles with different telemetry field sets and chemical-site docks', () => {
    expect(DRONE_PROFILES).toHaveLength(3);
    const [m30t, m3td, tether] = DRONE_PROFILES;

    expect(m30t?.model).toBe('Dock Drone M30T');
    expect(m3td?.model).toBe('Dock Drone M3TD');
    expect(tether?.model).toBe('Tether Drone T1');

    expect(m30t?.fieldKeys).toEqual([
      'battery_pct',
      'flight_mode',
      'wind_mps',
      'signal_quality',
      'rtk_fix',
      'distance_to_home_m',
    ]);
    expect(m3td?.fieldKeys).toEqual([
      'battery_pct',
      'battery_voltage_v',
      'satellites',
      'link_dbm',
      'ambient_temp_c',
    ]);
    expect(tether?.fieldKeys).toEqual(['tether_tension_n', 'power_source', 'altitude_limit_m']);

    for (const dock of Object.values(CHEMICAL_SITE_DOCKS)) {
      expect(dock.lat).toBeGreaterThanOrEqual(37.399);
      expect(dock.lat).toBeLessThanOrEqual(37.401);
      expect(dock.lng).toBeGreaterThanOrEqual(-121.901);
      expect(dock.lng).toBeLessThanOrEqual(-121.899);
    }
  });

  it('executes takeoff, waypoint flight within max speed 15 m/s, orbit, and RTH landing', () => {
    const profile = DRONE_PROFILES[0]!;
    let nowMs = 1_700_000_000_000;
    const drone = new SimulatedDrone(profile, nowMs);

    drone.takeOff(30, nowMs);
    const takeoffEvents: string[] = [];
    for (let i = 0; i < 45; i += 1) {
      nowMs += 200;
      const events = drone.step(0.2, nowMs);
      takeoffEvents.push(...events.map((e) => e.kind));
    }
    expect(takeoffEvents).toContain('took_off');
    expect(drone.getSnapshot(nowMs).flightMode).toBe('hover');
    expect(drone.getSnapshot(nowMs).position.altM).toBeCloseTo(30, 1);

    const targetLat = 37.40025;
    const targetLng = -121.89975;
    drone.goToWaypoint(targetLat, targetLng, 35, nowMs);
    for (let i = 0; i < 120; i += 1) {
      nowMs += 200;
      drone.step(0.2, nowMs);
      const snap = drone.getSnapshot(nowMs);
      expect(snap.speedMps).toBeLessThanOrEqual(15.0001);
      if (snap.flightMode === 'hover') break;
    }
    const atWaypoint = drone.getSnapshot(nowMs);
    expect(atWaypoint.flightMode).toBe('hover');
    expect(
      haversineMeters(
        { lat: atWaypoint.position.lat, lng: atWaypoint.position.lng },
        { lat: targetLat, lng: targetLng },
      ),
    ).toBeLessThan(3);

    drone.orbitPoint(targetLat, targetLng, 30, 9, 35, nowMs);
    for (let i = 0; i < 40; i += 1) {
      nowMs += 200;
      drone.step(0.2, nowMs);
    }
    const inOrbit = drone.getSnapshot(nowMs);
    expect(inOrbit.flightMode).toBe('orbit');
    expect(inOrbit.speedMps).toBeCloseTo(9, 1);
    const orbitDist = haversineMeters(
      { lat: inOrbit.position.lat, lng: inOrbit.position.lng },
      { lat: targetLat, lng: targetLng },
    );
    expect(orbitDist).toBeGreaterThan(24);
    expect(orbitDist).toBeLessThan(36);

    drone.returnToDock('test_rth', nowMs);
    const rthEvents = drone.step(0.2, nowMs + 200);
    nowMs += 200;
    expect(rthEvents.some((e) => e.kind === 'rth_started')).toBe(true);

    let landed = false;
    for (let i = 0; i < 200; i += 1) {
      nowMs += 200;
      const events = drone.step(0.2, nowMs);
      if (events.some((e) => e.kind === 'landed')) {
        landed = true;
        break;
      }
    }
    expect(landed).toBe(true);
    const dockedSnap = drone.getSnapshot(nowMs);
    expect(dockedSnap.flightMode).toBe('docked');
    expect(dockedSnap.position.altM).toBe(0);
  });

  it('clamps Tether Drone T1 within 100m tether limit and omits battery state', () => {
    const tetherProfile = DRONE_PROFILES[2]!;
    let nowMs = 1_700_000_000_000;
    const tether = new SimulatedDrone(tetherProfile, nowMs);

    tether.goToWaypoint(37.405, -121.892, 140, nowMs);
    for (let i = 0; i < 150; i += 1) {
      nowMs += 200;
      tether.step(0.2, nowMs);
    }
    const snap = tether.getSnapshot(nowMs);
    expect(snap.batteryPct).toBeNull();
    expect(snap.tethered).toBe(true);
    expect(snap.position.altM).toBeLessThanOrEqual(100);
    const distFromDock = haversineMeters(
      { lat: snap.position.lat, lng: snap.position.lng },
      { lat: tetherProfile.dock.lat, lng: tetherProfile.dock.lng },
    );
    expect(distFromDock).toBeLessThanOrEqual(101);
  });

  it('triggers battery_low at 25% and automatic rth_started with ETA at 20%', () => {
    const profile = DRONE_PROFILES[1]!;
    let nowMs = 1_700_000_000_000;
    const drone = new SimulatedDrone(profile, nowMs);

    drone.goToWaypoint(37.4004, -121.8992, 30, nowMs);
    drone.setFastDrain(5); // 5%/sec -> crosses 25% and 20% within ~16s

    const allEvents: Array<{ kind: string; data?: Record<string, unknown> }> = [];
    for (let i = 0; i < 200; i += 1) {
      nowMs += 200;
      const events = drone.step(0.2, nowMs);
      for (const e of events) {
        allEvents.push({ kind: e.kind, data: e.data });
      }
      if (drone.getSnapshot(nowMs).flightMode === 'docked' && i > 20) break;
    }

    const lowEvt = allEvents.find((e) => e.kind === 'battery_low');
    const rthEvt = allEvents.find((e) => e.kind === 'rth_started');
    const landedEvt = allEvents.find((e) => e.kind === 'landed');

    expect(lowEvt).toBeDefined();
    expect(rthEvt).toBeDefined();
    expect(typeof rthEvt?.data?.etaSec).toBe('number');
    expect(rthEvt?.data?.reason).toBe('battery_20pct');
    expect(landedEvt).toBeDefined();
  });

  it('supports stopping individual telemetry fields mid-flight and injecting link loss', () => {
    const profile = DRONE_PROFILES[0]!;
    let nowMs = 1_700_000_000_000;
    const drone = new SimulatedDrone(profile, nowMs);

    drone.takeOff(25, nowMs);
    drone.step(0.2, nowMs + 200);
    nowMs += 200;

    const fullMsg = drone.buildTelemetryMessage(nowMs);
    expect(fullMsg?.fields.wind_mps).toBeDefined();
    expect(fullMsg?.fields.battery_pct).toBeDefined();

    drone.setFieldMuted('wind_mps', true);
    const mutedMsg = drone.buildTelemetryMessage(nowMs + 200);
    expect(mutedMsg?.fields.wind_mps).toBeUndefined();
    expect(mutedMsg?.fields.battery_pct).toBeDefined();

    drone.forceLinkLoss(2_000, nowMs);
    expect(drone.buildTelemetryMessage(nowMs + 500)).toBeNull();

    const recoveredEvents = drone.step(2.0, nowMs + 2_500);
    expect(recoveredEvents.some((e) => e.kind === 'link_restored')).toBe(true);
    expect(drone.buildTelemetryMessage(nowMs + 2_500)).not.toBeNull();
  });

  it('produces valid binary CSI JPEG frames round-trippable via @lir/shared codecs', () => {
    const profile = DRONE_PROFILES[0]!;
    const stream = profile.streams[0]!;
    const rendered = renderVideoFrame({
      pose: {
        lat: profile.dock.lat,
        lng: profile.dock.lng,
        altM: 60,
        headingDeg: 0,
        gimbalPitchDeg: -90,
        gimbalYawDeg: 0,
        fovHDeg: stream.fovHDeg,
        fovVDeg: stream.fovVDeg,
        zoom: 1,
      },
      kind: stream.kind,
      timeSec: 0,
      droneName: profile.name,
      capturedAtMs: 1_700_000_000_123,
      frameNo: 7,
    });
    const jpeg = rendered.jpeg;
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8);
    expect(jpeg[jpeg.byteLength - 2]).toBe(0xff);
    expect(jpeg[jpeg.byteLength - 1]).toBe(0xd9);
    expect(rendered.width).toBe(640);
    expect(rendered.height).toBe(360);

    const packet = encodeCsiVideoFrame(
      {
        droneId: profile.droneId,
        streamId: stream.streamId,
        frameNo: 7,
        capturedAt: 1_700_000_000_123,
        width: rendered.width,
        height: rendered.height,
        mime: 'image/jpeg',
      },
      jpeg,
    );
    const decoded = decodeCsiVideoFrame(packet);
    expect(decoded.header.droneId).toBe(profile.droneId);
    expect(decoded.header.frameNo).toBe(7);
    expect(decoded.header.mime).toBe('image/jpeg');
    expect(decoded.payload.byteLength).toBe(jpeg.byteLength);
  });

  it('connects over WS CSI with x-sim-key, serves Cockpit UI, and records server.request.notify', async () => {
    const receivedHeaders: Array<string | string[] | undefined> = [];
    const receivedMessages: Array<ReturnType<typeof csiSimToServerMessageSchema.parse>> = [];
    const receivedVideoHeaders: number[] = [];

    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/csi' });
    activeWsServers.push(wss);
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const address = wss.address();
    if (typeof address !== 'object' || address === null) {
      throw new Error('Expected bound WebSocketServer address');
    }

    wss.on('connection', (socket, req) => {
      receivedHeaders.push(req.headers['x-sim-key']);
      socket.on('message', (raw: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
          const decoded = decodeCsiVideoFrame(bytes);
          receivedVideoHeaders.push(decoded.header.frameNo);
          return;
        }
        const parsed = csiSimToServerMessageSchema.parse(JSON.parse(raw.toString()));
        receivedMessages.push(parsed);
        if (parsed.type === 'sim.hello') {
          socket.send(
            JSON.stringify({
              type: 'server.ack',
              messageId: parsed.messageId,
              ok: true,
              serverTime: Date.now(),
            }),
          );
          socket.send(
            JSON.stringify({
              type: 'server.request.notify',
              incidentId: '11111111-1111-4111-8111-111111111111',
              requestId: '22222222-2222-4222-8222-222222222222',
              kind: 'look_at',
              target: { lat: 37.4001, lng: -121.8998 },
              note: 'Inspect roof valve thermal hotspot',
              createdAt: Date.now(),
            }),
          );
        }
      });
    });

    const service = new DroneSimulatorService({
      csiUrl: `ws://127.0.0.1:${address.port}/csi`,
      simApiKey: 'test-sim-secret',
      telemetryHz: 5,
      videoHz: 5,
      autoConnect: true,
      autoStartTimers: true,
    });
    activeServices.push(service);

    const cockpit = await startCockpitServer({ port: 0, host: '127.0.0.1', service });
    activeCockpits.push(cockpit);

    await waitUntil(
      () =>
        receivedMessages.some((m) => m.type === 'sim.hello') &&
        receivedMessages.filter((m) => m.type === 'drone.register').length === 3 &&
        receivedMessages.some((m) => m.type === 'drone.telemetry') &&
        receivedVideoHeaders.length > 0 &&
        service.getIncomingRequests().length === 1,
      'CSI registration, telemetry, video, and request notification',
    );

    expect(receivedHeaders[0]).toBe('test-sim-secret');

    const htmlRes = await fetch(cockpit.url);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain('Cockpit Stand-In');

    const stateRes = await fetch(`${cockpit.url}/api/state`);
    expect(stateRes.status).toBe(200);
    const initialState = (await stateRes.json()) as {
      drones: Array<{ droneId: string; activeStreamId: string; mutedFields: string[] }>;
      incomingRequests: Array<{ kind: string }>;
    };
    expect(initialState.drones).toHaveLength(3);
    expect(initialState.incomingRequests[0]?.kind).toBe('look_at');

    const m30tId = DRONE_PROFILES[0]!.droneId;
    const gotoRes = await fetch(`${cockpit.url}/api/drones/${m30tId}/goto`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lat: 37.4003, lng: -121.8996 }),
    });
    expect(gotoRes.status).toBe(200);

    const streamRes = await fetch(`${cockpit.url}/api/drones/${m30tId}/stream`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'thermal' }),
    });
    expect(streamRes.status).toBe(200);
    const streamData = (await streamRes.json()) as { drone: { activeStreamId: string } };
    expect(streamData.drone.activeStreamId).toBe('thermal');

    const muteRes = await fetch(`${cockpit.url}/api/drones/${m30tId}/fields/wind_mps/mute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ muted: true }),
    });
    expect(muteRes.status).toBe(200);
    const muteData = (await muteRes.json()) as { drone: { mutedFields: string[] } };
    expect(muteData.drone.mutedFields).toContain('wind_mps');

    const linkLossRes = await fetch(`${cockpit.url}/api/drones/${m30tId}/link-loss`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ durationSec: 3 }),
    });
    expect(linkLossRes.status).toBe(200);
    const lossData = (await linkLossRes.json()) as { drone: { linkLost: boolean } };
    expect(lossData.drone.linkLost).toBe(true);
  });
});
