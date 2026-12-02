import { minutes } from '../format.js';
import type { Scenario } from '../types.js';

const hall = { lat: 37.3894, lng: -121.8792 };

export const dataCentreBreakin: Scenario = {
  id: 'data-centre-breakin',
  title: 'Data hall break-in',
  durationMs: minutes(4),
  bots: [
    {
      id: 'security-1',
      name: 'Security 1',
      organization: 'Site Security',
      joinAtMs: 20_000,
      path: [{ lat: 37.3888, lng: -121.8798 }, hall],
      speedMps: 1.6,
      ack: 'random',
      ackDelayMs: { min: 1_000, max: 8_000 },
    },
  ],
  steps: [
    { atMs: 0, action: { type: 'spawn_drone', drone: 'm3td' } },
    { atMs: 8_000, action: { type: 'takeoff', drone: 'm3td', altM: 30 } },
    { atMs: 20_000, action: { type: 'fly', drone: 'm3td', ...hall, altM: 30, speedMps: 12 } },
    {
      atMs: minutes(1),
      action: { type: 'detection', drone: 'm3td', label: 'person', ...hall },
      outcome: 'intruder detected at T+1:00',
    },
    {
      atMs: minutes(2),
      action: { type: 'link_loss', drone: 'm3td', durationMs: 10_000 },
      outcome: 'short link loss at T+2:00',
    },
    {
      atMs: minutes(4),
      action: { type: 'spawn_bots' },
      outcome: 'break-in timeline complete at T+4:00',
    },
  ],
};
