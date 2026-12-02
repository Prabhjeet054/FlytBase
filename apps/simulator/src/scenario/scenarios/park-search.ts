import { minutes } from '../format.js';
import type { BotSpec, Scenario } from '../types.js';

const sectors = [
  { lat: 37.4222, lng: -121.9212 },
  { lat: 37.4221, lng: -121.9196 },
  { lat: 37.4212, lng: -121.9214 },
  { lat: 37.4204, lng: -121.9188 },
];

const volunteers: BotSpec[] = Array.from({ length: 12 }, (_, index) => {
  const sector = sectors[index % sectors.length]!;
  const bot: BotSpec = {
    id: `volunteer-${index + 1}`,
    name: `Volunteer ${index + 1}`,
    organization: 'Park Search',
    joinAtMs: index * 20_000,
    path: [
      { lat: sector.lat, lng: sector.lng },
      { lat: sector.lat - 0.0006, lng: sector.lng + 0.0005 },
    ],
    speedMps: 1.1,
    ack: index === 11 ? 'never' : 'random',
    ackDelayMs: { min: 2_000, max: 30_000 },
  };
  if (index === 3) {
    bot.stopAtMs = minutes(5);
    bot.stopForMs = minutes(12);
  }
  if (index === 5) bot.phoneDiesAtMs = minutes(8);
  if (index === 7) {
    bot.enterNoGoAtMs = minutes(10);
    bot.noGo = { lat: 37.41955, lng: -121.9216 };
  }
  return bot;
});

export const parkSearch: Scenario = {
  id: 'park-search',
  title: 'Missing child at dusk',
  durationMs: minutes(30),
  bots: volunteers,
  steps: [
    {
      atMs: 0,
      action: { type: 'spawn_drone', drone: 'm30t' },
      outcome: 'search drone on station at T+0:00',
    },
    { atMs: 15_000, action: { type: 'takeoff', drone: 'm30t', altM: 55 } },
    {
      atMs: minutes(1),
      action: { type: 'fly', drone: 'm30t', lat: 37.4218, lng: -121.9204, altM: 55 },
    },
    {
      atMs: minutes(3),
      action: { type: 'orbit', drone: 'm30t', lat: 37.421, lng: -121.92, radiusM: 80, altM: 60 },
      outcome: 'orbiting search sectors at T+3:00',
    },
    {
      atMs: minutes(14),
      action: { type: 'detection', drone: 'm30t', label: 'person', lat: 37.4208, lng: -121.9194 },
      outcome: 'possible child detection at T+14:00',
    },
    {
      atMs: minutes(30),
      action: { type: 'spawn_bots' },
      outcome: 'park search timeline complete at T+30:00',
    },
  ],
};
