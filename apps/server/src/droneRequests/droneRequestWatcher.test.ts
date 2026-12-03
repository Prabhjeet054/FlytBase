import {
  createInitialState,
  fromEnu,
  type DroneRequest,
  type IncidentEvent,
  type IncidentState,
} from '@lir/shared';
import { describe, expect, it } from 'vitest';
import type { EventStore } from '../events/eventStore.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';
import { DroneRequestWatcher } from './droneRequestWatcher.js';

const INCIDENT = '11111111-1111-4111-8111-111111111111';
const DRONE = '33333333-3333-4333-8333-333333333331';
const ANA = '44444444-4444-4444-8444-444444444441';
const origin = { lat: 37.4, lng: -121.9 };
const place = (eastM: number) => fromEnu(origin, eastM, 0);

function setup() {
  let now = 1_700_000_000_000;
  const state: IncidentState = createInitialState();
  const appended: DroneRequest[] = [];
  const watchDrone = () => {
    const at = now;
    state.drones[DRONE] = {
      id: DRONE,
      name: 'Drone 2',
      model: 'M30T',
      source: 'csi',
      capabilities: [],
      status: 'flying',
      lastTelemetryAt: at,
      attached: true,
      telemetry: {},
      position: { lat: origin.lat, lng: origin.lng, headingDeg: 0, capturedAt: at, receivedAt: at },
      camera: {
        altM: 100,
        headingDeg: 0,
        gimbalPitchDeg: -90,
        gimbalYawDeg: 0,
        fovHDeg: 80,
        fovVDeg: 60,
        zoom: 1,
        streamKind: 'wide',
        capturedAt: at,
        receivedAt: at,
      },
      streamState: 'live',
      warnings: [],
    };
  };
  const movePerson = (eastM: number) => {
    const point = place(eastM);
    state.participants[ANA] = {
      id: ANA,
      displayName: 'Ana',
      role: 'field',
      team: 'Crew 2',
      position: { lat: point.lat, lng: point.lng, capturedAt: now, receivedAt: now },
    } as never;
  };
  const watcher = new DroneRequestWatcher({
    projections: { getOrLoad: async () => state } as unknown as IncidentProjectionManager,
    eventStore: {
      append: async (
        _incident: string,
        _type: string,
        _actor: unknown,
        _at: number,
        payload: DroneRequest,
      ) => {
        appended.push(payload);
        state.droneRequests[payload.id] = payload;
        watcher.handleEvent({
          incidentId: INCIDENT,
          type: 'drone_request.updated',
          payload,
        } as IncidentEvent);
      },
    } as unknown as EventStore,
    now: () => now,
    setInterval: () => 'timer',
    clearInterval: () => undefined,
  });
  const accept = (request: Partial<DroneRequest>) => {
    const payload: DroneRequest = {
      id: '55555555-5555-4555-8555-555555555551',
      kind: 'look_at',
      target: place(400),
      note: '',
      status: 'accepted',
      requestedBy: ANA,
      assignedDroneId: DRONE,
      timestamps: { createdAt: now, acceptedAt: now },
      ...request,
    };
    state.droneRequests[payload.id] = payload;
    watcher.handleEvent({
      incidentId: INCIDENT,
      type: 'drone_request.updated',
      payload,
    } as IncidentEvent);
  };
  return {
    state,
    appended,
    watcher,
    watchDrone,
    movePerson,
    accept,
    advance: (ms: number) => {
      now += ms;
      watchDrone();
    },
  };
}

describe('DroneRequestWatcher', () => {
  it('moves an accepted request to in progress once the footprint covers the target', async () => {
    const scene = setup();
    scene.watchDrone();
    scene.accept({});
    await scene.watcher.tick();
    expect(scene.appended).toEqual([]);
    scene.state.droneRequests['55555555-5555-4555-8555-555555555551']!.target = place(20);
    await scene.watcher.tick();
    expect(scene.appended.map((request) => request.status)).toEqual(['in_progress']);
    await scene.watcher.tick();
    expect(scene.appended).toHaveLength(1);
  });

  it('reports a followed crew lost after 20 s out of view, and found again', async () => {
    const scene = setup();
    scene.watchDrone();
    scene.movePerson(10);
    scene.accept({ kind: 'follow', target: { team: 'Crew 2' } });
    await scene.watcher.tick();
    expect(scene.appended.at(-1)).toMatchObject({ status: 'in_progress', coverage: 'covered' });

    scene.movePerson(400);
    await scene.watcher.tick();
    scene.advance(15_000);
    await scene.watcher.tick();
    expect(scene.appended.at(-1)?.coverage).toBe('covered');
    scene.advance(6_000);
    await scene.watcher.tick();
    expect(scene.appended.at(-1)).toMatchObject({ status: 'in_progress', coverage: 'lost' });

    scene.movePerson(5);
    await scene.watcher.tick();
    expect(scene.appended.at(-1)?.coverage).toBe('covered');
    expect(scene.appended.map((request) => request.coverage)).toEqual([
      'covered',
      'lost',
      'covered',
    ]);
  });
});
