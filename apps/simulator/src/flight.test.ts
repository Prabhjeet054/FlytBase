import { computeFreshness, haversineMeters } from '@lir/shared';
import { describe, expect, it } from 'vitest';
import { SimulatedDrone } from './droneModel.js';
import { DRONE_PROFILES, type DroneModelProfile } from './profiles.js';

const EARTH_RADIUS_M = 6_371_000;

function northOf(lat: number, distanceM: number): number {
  return lat + (distanceM / EARTH_RADIUS_M) * (180 / Math.PI);
}

function advance(drone: SimulatedDrone, nowMs: number, dtSec: number): number {
  const next = nowMs + Math.round(dtSec * 1_000);
  drone.step(dtSec, next);
  return next;
}

describe('simulated flight', () => {
  it('reaches a waypoint 300 m away at 10 m/s in about 30 s of simulated time', () => {
    const profile = DRONE_PROFILES[0]!;
    let nowMs = 1_700_000_000_000;
    const drone = new SimulatedDrone(profile, nowMs);
    const target = { lat: northOf(profile.dock.lat, 300), lng: profile.dock.lng };
    expect(haversineMeters(profile.dock, target)).toBeCloseTo(300, 0);

    drone.goToWaypoint(target.lat, target.lng, 30, nowMs, 10);
    let elapsedSec = 0;
    const dtSec = 0.1;
    while (drone.getSnapshot(nowMs).flightMode === 'waypoint' && elapsedSec < 40) {
      nowMs = advance(drone, nowMs, dtSec);
      elapsedSec += dtSec;
      if (elapsedSec > 1 && elapsedSec < 20) {
        expect(drone.getSnapshot(nowMs).speedMps).toBeCloseTo(10, 1);
      }
    }

    const arrived = drone.getSnapshot(nowMs);
    expect(arrived.flightMode).toBe('hover');
    expect(haversineMeters(arrived.position, target)).toBeLessThan(1.5);
    expect(elapsedSec).toBeGreaterThan(29);
    expect(elapsedSec).toBeLessThan(31);
  });

  it('holds an orbit within 5% of the commanded radius', () => {
    const profile = DRONE_PROFILES[0]!;
    let nowMs = 1_700_000_000_000;
    const drone = new SimulatedDrone(profile, nowMs);
    const radiusM = 40;
    const center = { lat: northOf(profile.dock.lat, radiusM), lng: profile.dock.lng };
    drone.orbitPoint(center.lat, center.lng, radiusM, 8, 30, nowMs);

    const samples: number[] = [];
    for (let i = 0; i < 200; i += 1) {
      nowMs = advance(drone, nowMs, 0.2);
      const snap = drone.getSnapshot(nowMs);
      expect(snap.flightMode).toBe('orbit');
      const distance = haversineMeters(snap.position, center);
      if (samples.length > 0 || Math.abs(distance - radiusM) / radiusM <= 0.05) {
        samples.push(distance);
      }
    }

    expect(samples.length).toBeGreaterThan(20);
    for (const distance of samples) {
      expect(Math.abs(distance - radiusM) / radiusM).toBeLessThanOrEqual(0.05);
    }
  });

  it('fires battery_low once at 25%, then returns home at 20% and lands on the dock', () => {
    const profile = DRONE_PROFILES[1]!;
    let nowMs = 1_700_000_000_000;
    const drone = new SimulatedDrone(profile, nowMs);
    drone.takeOff(20, nowMs);
    for (let i = 0; i < 30 && drone.getSnapshot(nowMs).flightMode !== 'hover'; i += 1) {
      nowMs = advance(drone, nowMs, 0.5);
    }
    expect(drone.getSnapshot(nowMs).flightMode).toBe('hover');

    drone.setFastDrain(1);
    const events: Array<{ kind: string; data?: Record<string, unknown> }> = [];
    for (let i = 0; i < 200; i += 1) {
      nowMs += 1_000;
      const batch = drone.step(1, nowMs);
      events.push(...batch.map((event) => ({ kind: event.kind, data: event.data })));
      const battery = drone.getSnapshot(nowMs).batteryPct ?? 100;
      if (!events.some((event) => event.kind === 'battery_low')) {
        expect(battery).toBeGreaterThan(25);
      }
      if (events.some((event) => event.kind === 'rth_started')) {
        expect(battery).toBeLessThanOrEqual(20);
      }
      if (
        drone.getSnapshot(nowMs).flightMode === 'docked' &&
        events.some((event) => event.kind === 'battery_low')
      ) {
        break;
      }
    }

    const lows = events.filter((event) => event.kind === 'battery_low');
    expect(lows).toHaveLength(1);
    expect(lows[0]?.data?.batteryPct).toBeLessThanOrEqual(25);
    expect(lows[0]?.data?.batteryPct).toBeGreaterThan(20);

    const rth = events.find((event) => event.kind === 'rth_started');
    expect(rth?.data?.reason).toBe('battery_20pct');
    expect(rth?.data?.batteryPct).toBeLessThanOrEqual(20);
    expect(events.some((event) => event.kind === 'landed')).toBe(true);

    const docked = drone.getSnapshot(nowMs);
    expect(docked.flightMode).toBe('docked');
    expect(docked.position.altM).toBe(profile.dock.altM);
    expect(haversineMeters(docked.position, profile.dock)).toBeLessThan(1);
  });

  it('sends each model its own telemetry fields and never a battery field from the tether', () => {
    const nowMs = 1_700_000_000_000;
    const fieldSets = DRONE_PROFILES.map((profile) => fieldKeysOf(profile, nowMs));
    expect(new Set(fieldSets.map((keys) => keys.join('|'))).size).toBe(DRONE_PROFILES.length);

    for (const profile of DRONE_PROFILES) {
      const keys = fieldKeysOf(profile, nowMs);
      expect(keys).toEqual([...profile.fieldKeys].sort());
    }

    const tether = fieldKeysOf(DRONE_PROFILES[2]!, nowMs);
    expect(tether.some((key) => key.toLowerCase().includes('battery'))).toBe(false);
    const tetherDrone = new SimulatedDrone(DRONE_PROFILES[2]!, nowMs);
    expect(tetherDrone.getSnapshot(nowMs).batteryPct).toBeNull();
    expect(tetherDrone.buildTelemetryMessage(nowMs)?.fields.battery_pct).toBeUndefined();
    expect(tetherDrone.buildTelemetryMessage(nowMs)?.fields.battery_voltage_v).toBeUndefined();
  });

  it('drops M3TD ambient_temp_c after 10 s so it is Stale at 16 s while position stays Live', () => {
    const profile = DRONE_PROFILES.find((candidate) => candidate.kind === 'm3td')!;
    const startMs = 1_700_000_000_000;
    let nowMs = startMs;
    const drone = new SimulatedDrone(profile, nowMs);
    drone.scheduleFieldDrop('ambient_temp_c', 10_000);

    let lastFieldAt: number | null = null;
    let lastPositionAt = startMs;
    for (let second = 1; second <= 16; second += 1) {
      nowMs = advance(drone, nowMs, 1);
      const message = drone.buildTelemetryMessage(nowMs);
      expect(message).not.toBeNull();
      lastPositionAt = message!.capturedAt;
      if (message!.fields.ambient_temp_c) {
        lastFieldAt = message!.capturedAt;
        expect(second).toBeLessThanOrEqual(10);
      } else {
        expect(second).toBeGreaterThanOrEqual(10);
      }
    }

    expect(lastFieldAt).not.toBeNull();
    expect(lastPositionAt - startMs).toBe(16_000);
    const observedAt = startMs + 16_000;
    expect(
      computeFreshness({
        kind: 'droneTelemetry',
        capturedAt: lastFieldAt,
        receivedAt: lastFieldAt,
        now: observedAt,
        sourceConnected: true,
      }).state,
    ).toBe('stale');
    expect(
      computeFreshness({
        kind: 'dronePosition',
        capturedAt: lastPositionAt,
        receivedAt: lastPositionAt,
        now: observedAt,
        sourceConnected: true,
      }).state,
    ).toBe('live');
  });
});

function fieldKeysOf(profile: DroneModelProfile, nowMs: number): string[] {
  const message = new SimulatedDrone(profile, nowMs).buildTelemetryMessage(nowMs);
  return Object.keys(message?.fields ?? {}).sort();
}
