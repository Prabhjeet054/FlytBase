import { minutes } from '../format.js';
import type { Scenario } from '../types.js';

const substation = { lat: 37.39055, lng: -121.8805 };
const levels = [8, 25, 48, 80, 120, 165];

export const floodEstate: Scenario = {
  id: 'flood-estate',
  title: 'Estate flood, substation water',
  durationMs: minutes(20),
  bots: [
    {
      id: 'utility-1',
      name: 'Utility 1',
      organization: 'Grid',
      joinAtMs: minutes(1),
      path: [{ lat: 37.3892, lng: -121.881 }, substation],
      speedMps: 1.2,
      ack: 'random',
      ackDelayMs: { min: 2_000, max: 12_000 },
    },
    {
      id: 'utility-dead-spot',
      name: 'Utility 2',
      organization: 'Grid',
      joinAtMs: minutes(2),
      path: [
        { lat: 37.389, lng: -121.879 },
        { lat: 37.3902, lng: -121.8794 },
      ],
      speedMps: 1,
      ack: 'never',
    },
  ],
  steps: [
    {
      atMs: 0,
      action: { type: 'spawn_drone', drone: 'sensor' },
      outcome: 'fixed water sensor online at T+0:00',
    },
    { atMs: 5_000, action: { type: 'spawn_drone', drone: 'm30t' } },
    { atMs: 20_000, action: { type: 'takeoff', drone: 'm30t', altM: 40 } },
    {
      atMs: minutes(1),
      action: { type: 'orbit', drone: 'm30t', ...substation, radiusM: 35, altM: 40 },
    },
    ...levels.map((cm, index) => ({
      atMs: minutes(index * 3),
      action: { type: 'water_level' as const, cm },
      outcome: `water_level_cm ${cm} from sensor drone at T+${index * 3}:00`,
    })),
    {
      atMs: minutes(20),
      action: { type: 'spawn_bots' },
      outcome: 'flood timeline complete at T+20:00',
    },
  ],
};
