export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface BotSpec {
  id: string;
  name: string;
  organization: string;
  joinAtMs: number;
  path: LatLngPoint[];
  speedMps: number;
  /** Scenario time when walking pauses. */
  stopAtMs?: number;
  stopForMs?: number;
  phoneDiesAtMs?: number;
  enterNoGoAtMs?: number;
  noGo?: LatLngPoint;
  ack: 'random' | 'never';
  ackDelayMs?: { min: number; max: number };
}

export type ScenarioAction =
  | { type: 'spawn_drone'; drone: 'm30t' | 'm3td' | 'tether' | 'sensor' }
  | { type: 'takeoff'; drone: 'm30t' | 'm3td' | 'tether' | 'sensor'; altM: number }
  | {
      type: 'fly';
      drone: 'm30t' | 'm3td' | 'tether' | 'sensor';
      lat: number;
      lng: number;
      altM?: number;
      speedMps?: number;
    }
  | {
      type: 'orbit';
      drone: 'm30t' | 'm3td' | 'tether' | 'sensor';
      lat: number;
      lng: number;
      radiusM: number;
      altM?: number;
    }
  | { type: 'start_fire'; lat: number; lng: number }
  | { type: 'grow_fire'; scale: number }
  | { type: 'change_wind'; eastMps: number; northMps: number }
  | { type: 'add_person'; id: string; lat: number; lng: number; onRoof: boolean }
  | {
      type: 'detection';
      drone: 'm30t' | 'm3td' | 'tether' | 'sensor';
      label: string;
      lat: number;
      lng: number;
    }
  | { type: 'drain_battery'; drone: 'm30t' | 'm3td' | 'tether' | 'sensor'; ratePctPerSec: number }
  | { type: 'link_loss'; drone: 'm30t' | 'm3td' | 'tether' | 'sensor'; durationMs: number }
  | {
      type: 'freeze_stream';
      drone: 'm30t' | 'm3td' | 'tether' | 'sensor';
      streamId: string;
      durationMs: number;
    }
  | { type: 'launch_drone'; drone: 'm30t' | 'm3td' | 'tether' | 'sensor'; altM: number }
  | { type: 'water_level'; cm: number }
  | { type: 'spawn_bots' };

export interface ScenarioStep {
  atMs: number;
  action: ScenarioAction;
  /** Human outcome written for tests and the review, e.g. "person_on_roof detected at T+6:00". */
  outcome?: string;
}

export interface Scenario {
  id: string;
  title: string;
  durationMs: number;
  bots: BotSpec[];
  steps: ScenarioStep[];
}

export interface ExpectedOutcome {
  id: string;
  atMs: number;
  label: string;
}

export interface ExpectedOutcomesFile {
  scenario: string;
  title: string;
  durationMs: number;
  speed: number;
  outcomes: ExpectedOutcome[];
}
