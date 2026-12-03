import { describe, expect, it } from 'vitest';
import { fromEnu } from '../geo/footprint.js';
import type { DroneRequest } from '../schemas/drone-request.js';
import { createInitialState } from '../state/reducer.js';
import type { IncidentState } from '../state/types.js';
import {
  droneCoversTarget,
  droneRequestInvolves,
  droneRequestQueue,
  droneRequestStatusText,
  isDroneTeamRole,
  suggestDrone,
} from './requests.js';

const now = 1_700_000_100_000;
const origin = { lat: 37.4, lng: -121.9 };
const DRONE_1 = '33333333-3333-4333-8333-333333333331';
const DRONE_2 = '33333333-3333-4333-8333-333333333332';
const ANA = '44444444-4444-4444-8444-444444444441';
const BEN = '44444444-4444-4444-8444-444444444442';
const BOSS = '44444444-4444-4444-8444-444444444443';

function place(eastM: number, northM: number) {
  return fromEnu(origin, eastM, northM);
}

/** A drone looking straight down from 100 m: a footprint roughly 170 m by 115 m around it. */
function addDrone(
  state: IncidentState,
  id: string,
  name: string,
  eastM: number,
  options: { battery?: number; ageMs?: number } = {},
) {
  const position = place(eastM, 0);
  const at = now - (options.ageMs ?? 400);
  state.drones[id] = {
    id,
    name,
    model: 'M30T',
    source: 'csi',
    capabilities: [],
    status: 'flying',
    lastTelemetryAt: at,
    attached: true,
    telemetry:
      options.battery === undefined
        ? {}
        : { battery_pct: { value: options.battery, capturedAt: at, receivedAt: at } as never },
    position: {
      lat: position.lat,
      lng: position.lng,
      headingDeg: 0,
      capturedAt: at,
      receivedAt: at,
    },
    camera: {
      altM: 100,
      headingDeg: 0,
      gimbalPitchDeg: -90,
      gimbalYawDeg: 0,
      fovHDeg: 80,
      fovVDeg: 60,
      zoom: 1,
      streamKind: 'thermal',
      capturedAt: at,
      receivedAt: at,
    },
    streamState: 'live',
    warnings: [],
  };
}

function person(
  state: IncidentState,
  id: string,
  name: string,
  eastM: number,
  extra: Record<string, unknown> = {},
) {
  const position = place(eastM, 0);
  state.participants[id] = {
    id,
    displayName: name,
    role: 'field',
    position: { lat: position.lat, lng: position.lng, capturedAt: now, receivedAt: now },
    ...extra,
  } as never;
}

function request(fields: Partial<DroneRequest>): DroneRequest {
  return {
    id: '55555555-5555-4555-8555-555555555551',
    kind: 'look_at',
    target: place(0, 0),
    note: '',
    status: 'open',
    requestedBy: ANA,
    timestamps: { createdAt: now },
    ...fields,
  };
}

describe('drone requests', () => {
  it('suggests the drone that already sees the target, even when another is closer', () => {
    const state = createInitialState();
    addDrone(state, DRONE_1, 'Drone 1', 0);
    addDrone(state, DRONE_2, 'Drone 2', 150);
    // 60 m west of Drone 1 is inside its footprint only; 200 m east is inside Drone 2's only.
    expect(suggestDrone(state, place(-60, 0), now)).toEqual({
      droneId: DRONE_1,
      reason: 'sees_target',
    });
    expect(suggestDrone(state, place(200, 0), now)).toEqual({
      droneId: DRONE_2,
      reason: 'sees_target',
    });
  });

  it('otherwise suggests the closest live drone with more than 30% battery, else none', () => {
    const state = createInitialState();
    addDrone(state, DRONE_1, 'Drone 1', 0, { battery: 22 });
    addDrone(state, DRONE_2, 'Drone 2', 800, { battery: 80 });
    expect(suggestDrone(state, place(400, 0), now)).toEqual({
      droneId: DRONE_2,
      reason: 'closest',
    });
    state.drones[DRONE_2]!.attached = false;
    expect(suggestDrone(state, place(400, 0), now)).toEqual({ reason: 'none' });
  });

  it('follows a team by their live positions and reports when they leave the footprint', () => {
    const state = createInitialState();
    addDrone(state, DRONE_1, 'Drone 1', 0);
    person(state, ANA, 'Ana', 10, { team: 'Crew 2' });
    person(state, BEN, 'Ben', -20, { team: 'Crew 2' });
    expect(droneCoversTarget(state, DRONE_1, { team: 'Crew 2' }, now)).toBe(true);
    const moved = place(400, 0);
    state.participants[BEN]!.position = {
      lat: moved.lat,
      lng: moved.lng,
      capturedAt: now,
      receivedAt: now,
    };
    expect(droneCoversTarget(state, DRONE_1, { team: 'Crew 2' }, now)).toBe(false);
  });

  it('orders the queue urgent first, then oldest first, and drops finished requests', () => {
    const queue = droneRequestQueue([
      request({ id: '55555555-5555-4555-8555-555555555551', timestamps: { createdAt: 1 } }),
      request({
        id: '55555555-5555-4555-8555-555555555552',
        timestamps: { createdAt: 3 },
        urgency: 'urgent',
      }),
      request({
        id: '55555555-5555-4555-8555-555555555553',
        timestamps: { createdAt: 2 },
        status: 'done',
      }),
      request({
        id: '55555555-5555-4555-8555-555555555554',
        timestamps: { createdAt: 0 },
        status: 'accepted',
      }),
    ]);
    expect(queue.map((item) => item.id.slice(-1))).toEqual(['2', '4', '1']);
  });

  it('describes each transition for the requester and knows who is involved', () => {
    const state = createInitialState();
    addDrone(state, DRONE_2, 'Drone 2', 0);
    person(state, ANA, 'Ana', 0, { team: 'Crew 2' });
    person(state, BEN, 'Pilot Ben', 0);
    person(state, BOSS, 'Boss', 0, { role: 'owner' });
    expect(droneRequestStatusText(state, request({}))).toBe('Sent');
    expect(
      droneRequestStatusText(
        state,
        request({ status: 'accepted', handledBy: BEN, assignedDroneId: DRONE_2 }),
      ),
    ).toBe('Accepted by Pilot Ben (Drone 2)');
    const follow = request({
      kind: 'follow',
      target: { team: 'Crew 2' },
      status: 'in_progress',
      assignedDroneId: DRONE_2,
    });
    expect(droneRequestStatusText(state, follow)).toBe('Drone 2 is watching Crew 2');
    expect(droneRequestStatusText(state, { ...follow, coverage: 'lost' })).toBe(
      'Drone 2 lost Crew 2',
    );
    expect(
      droneRequestStatusText(state, request({ status: 'declined', declineReason: 'Battery swap' })),
    ).toBe('Declined: Battery swap');
    expect(droneRequestInvolves(state, { ...follow, requestedBy: BEN }, ANA)).toBe(true);
    expect(droneRequestInvolves(state, { ...follow, requestedBy: BEN }, BOSS)).toBe(true);
    expect(droneRequestInvolves(state, request({ requestedBy: ANA }), BEN)).toBe(false);
    expect(isDroneTeamRole('operator')).toBe(true);
    expect(isDroneTeamRole('field')).toBe(false);
  });
});
