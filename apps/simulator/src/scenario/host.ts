import type { DroneSimulatorService } from '../csiClient.js';
import { DRONE_PROFILES, type DroneModelProfile } from '../profiles.js';
import { SITE_ORIGIN } from '../video/world.js';
import {
  addScenarioPerson,
  resetScenarioWorld,
  setScenarioFire,
  setScenarioGrowth,
  setScenarioWind,
} from '../video/worldScenario.js';
import { ParticipantBot } from './bots.js';
import type { BotSpec, ScenarioAction } from './types.js';

export interface ScenarioHost {
  log(line: string): void;
  apply(
    action: ScenarioAction,
    speed: number,
    schedule: (fn: () => void, wallMs: number) => void,
  ): void;
  startBot(bot: BotSpec, scenarioAtMs: number): void;
}

export interface LiveScenarioHost extends ScenarioHost {
  close(): void;
}

export function createLiveHost(
  service: DroneSimulatorService,
  inviteUrl: string,
  speed: number,
): LiveScenarioHost {
  const bots: ParticipantBot[] = [];
  resetScenarioWorld();
  return {
    log(line) {
      console.log(`[scenario] ${line}`);
    },
    apply(action, stepSpeed, schedule) {
      applyLive(service, action, stepSpeed, schedule);
    },
    startBot(bot, scenarioAtMs) {
      if (!inviteUrl) return;
      const participant = new ParticipantBot(bot, inviteUrl, speed);
      bots.push(participant);
      void participant.start(scenarioAtMs).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'join failed';
        console.log(`[scenario] ${bot.id} ${message}`);
      });
    },
    close() {
      for (const bot of bots) bot.close();
    },
  };
}

export const WATER_SENSOR_ID = 'd0000004-0000-4000-8000-000000000004';

const SENSOR: DroneModelProfile = {
  kind: 'tether_t1',
  droneId: WATER_SENSOR_ID,
  name: 'Substation sensor',
  model: 'Tether Drone T1',
  capabilities: ['video.rgb'],
  streams: [{ streamId: 'rgb', kind: 'rgb', width: 640, height: 360, fovHDeg: 70, fovVDeg: 40 }],
  dock: {
    id: 'sensor-substation',
    name: 'Substation sensor',
    siteId: 'chemical-site',
    lat: 37.39055,
    lng: -121.8805,
    altM: 0,
  },
  hasBattery: false,
  tethered: true,
  maxSpeedMps: 1,
  climbRateMps: 1,
  maxAltitudeM: 10,
  defaultCruiseAltM: 2,
  fieldKeys: ['water_level_cm'],
};

function profileFor(name: 'm30t' | 'm3td' | 'tether' | 'sensor'): DroneModelProfile {
  if (name === 'm30t') return DRONE_PROFILES[0]!;
  if (name === 'm3td') return DRONE_PROFILES[1]!;
  if (name === 'tether') return DRONE_PROFILES[2]!;
  return SENSOR;
}

function applyLive(
  service: DroneSimulatorService,
  action: ScenarioAction,
  speed: number,
  schedule: (fn: () => void, wallMs: number) => void,
): void {
  const now = Date.now();
  if (action.type === 'spawn_bots' || action.type === 'start_fire') {
    if (action.type === 'start_fire') setScenarioFire(SITE_ORIGIN, action.lat, action.lng);
    return;
  }
  if (action.type === 'grow_fire') {
    setScenarioGrowth(action.scale);
    return;
  }
  if (action.type === 'change_wind') {
    setScenarioWind(action.eastMps, action.northMps);
    return;
  }
  if (action.type === 'add_person') {
    addScenarioPerson(SITE_ORIGIN, action.id, action.lat, action.lng, action.onRoof ? 10 : 1.6);
    return;
  }
  if (action.type === 'water_level') {
    const drone = service.addDrone(SENSOR);
    drone.setTelemetryField('water_level_cm', {
      value: action.cm,
      unit: 'cm',
      label: 'Water level',
    });
    return;
  }
  const profile = profileFor(action.drone);
  const drone = service.addDrone(profile);
  switch (action.type) {
    case 'spawn_drone':
      return;
    case 'takeoff':
    case 'launch_drone':
      drone.takeOff(action.altM, now);
      return;
    case 'fly':
      drone.goToWaypoint(action.lat, action.lng, action.altM, now, action.speedMps);
      return;
    case 'orbit':
      drone.orbitPoint(action.lat, action.lng, action.radiusM, 8, action.altM, now);
      return;
    case 'detection':
      service.publishCsi({
        type: 'drone.detection',
        droneId: drone.droneId,
        capturedAt: now,
        streamId: drone.activeStream.streamId,
        label: action.label,
        confidence: 0.91,
        lat: action.lat,
        lng: action.lng,
      });
      return;
    case 'drain_battery':
      drone.setFastDrain(action.ratePctPerSec);
      return;
    case 'link_loss':
      drone.forceLinkLoss(action.durationMs / speed, now);
      return;
    case 'freeze_stream':
      service.freezeStream(drone.droneId, action.streamId);
      schedule(
        () => service.resumeStream(drone.droneId, action.streamId),
        action.durationMs / speed,
      );
      return;
    default:
      return;
  }
}

export function createRecordingHost(): ScenarioHost & {
  lines: string[];
  actions: ScenarioAction[];
} {
  const lines: string[] = [];
  const actions: ScenarioAction[] = [];
  return {
    lines,
    actions,
    log(line) {
      lines.push(line);
    },
    apply(action) {
      actions.push(action);
    },
    startBot(bot) {
      actions.push({ type: 'spawn_bots' });
      lines.push(`bot:${bot.id}`);
    },
  };
}
