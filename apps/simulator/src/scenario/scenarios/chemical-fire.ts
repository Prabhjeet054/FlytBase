import { minutes } from '../format.js';
import type { BotSpec, Scenario } from '../types.js';

const tank = { lat: 37.40024, lng: -121.90033 };
const roof = { lat: 37.39982, lng: -121.90043 };

const crews: BotSpec[] = [
  {
    id: 'engine-1',
    name: 'Engine 1',
    organization: 'County Fire',
    joinAtMs: minutes(1),
    path: [
      { lat: 37.3992, lng: -121.90096 },
      { lat: 37.4002, lng: -121.90096 },
      { lat: 37.4007, lng: -121.9007 },
    ],
    speedMps: 1.4,
    ack: 'random',
    ackDelayMs: { min: 2_000, max: 20_000 },
  },
  {
    id: 'engine-2',
    name: 'Engine 2',
    organization: 'County Fire',
    joinAtMs: minutes(2),
    path: [
      { lat: 37.3992, lng: -121.89957 },
      { lat: 37.4004, lng: -121.89957 },
    ],
    speedMps: 1.3,
    ack: 'random',
    ackDelayMs: { min: 3_000, max: 25_000 },
  },
  {
    id: 'hazmat-dead-spot',
    name: 'Hazmat',
    organization: 'County Fire',
    joinAtMs: minutes(3),
    path: [
      { lat: 37.3995, lng: -121.9004 },
      { lat: 37.4001, lng: -121.9002 },
    ],
    speedMps: 1.1,
    ack: 'never',
  },
  {
    id: 'medic-1',
    name: 'Medic 1',
    organization: 'County EMS',
    joinAtMs: minutes(1.5),
    path: [
      { lat: 37.3993, lng: -121.9005 },
      { lat: 37.40005, lng: -121.90045 },
    ],
    speedMps: 1.2,
    ack: 'random',
    ackDelayMs: { min: 2_000, max: 15_000 },
  },
  {
    id: 'medic-2',
    name: 'Medic 2',
    organization: 'County EMS',
    joinAtMs: minutes(2.5),
    path: [
      { lat: 37.3994, lng: -121.8998 },
      { lat: 37.4002, lng: -121.8999 },
    ],
    speedMps: 1.2,
    ack: 'random',
    ackDelayMs: { min: 2_000, max: 15_000 },
  },
  {
    id: 'battalion',
    name: 'Battalion',
    organization: 'County Fire',
    joinAtMs: minutes(4),
    path: [
      { lat: 37.39935, lng: -121.90082 },
      { lat: 37.3999, lng: -121.9006 },
    ],
    speedMps: 1,
    ack: 'random',
    ackDelayMs: { min: 1_000, max: 10_000 },
  },
];

export const chemicalFire: Scenario = {
  id: 'chemical-fire',
  title: 'Chemical storage fire',
  durationMs: minutes(45),
  bots: crews,
  steps: [
    { atMs: 0, action: { type: 'spawn_drone', drone: 'm30t' } },
    { atMs: 10_000, action: { type: 'takeoff', drone: 'm30t', altM: 45 } },
    { atMs: minutes(1), action: { type: 'fly', drone: 'm30t', ...tank, altM: 45, speedMps: 10 } },
    { atMs: minutes(2), action: { type: 'orbit', drone: 'm30t', ...tank, radiusM: 40, altM: 45 } },
    {
      atMs: minutes(2.5),
      action: { type: 'start_fire', ...tank },
      outcome: 'fire started at Tank 3 at T+2:30',
    },
    {
      atMs: minutes(2.5),
      action: { type: 'detection', drone: 'm30t', label: 'hotspot', ...tank },
      outcome: 'fire hotspot detected at T+2:30',
    },
    {
      atMs: minutes(4),
      action: { type: 'grow_fire', scale: 1.8 },
      outcome: 'fire polygon growing at T+4:00',
    },
    {
      atMs: minutes(4),
      action: { type: 'detection', drone: 'm30t', label: 'hotspot', lat: tank.lat + 0.00004, lng: tank.lng },
      outcome: 'fire hotspot growing at T+4:00',
    },
    {
      atMs: minutes(5),
      action: { type: 'change_wind', eastMps: 3.5, northMps: -1.2 },
      outcome: 'wind shifted at T+5:00',
    },
    {
      atMs: minutes(6),
      action: { type: 'add_person', id: 'person_on_roof', ...roof, onRoof: true },
    },
    {
      atMs: minutes(6),
      action: { type: 'detection', drone: 'm30t', label: 'person', ...roof },
      outcome: 'person_on_roof detected at T+6:00',
    },
    {
      atMs: minutes(12),
      action: { type: 'launch_drone', drone: 'm3td', altM: 50 },
      outcome: 'second drone launched at T+12:00',
    },
    {
      atMs: minutes(20),
      action: { type: 'drain_battery', drone: 'm30t', ratePctPerSec: 2 },
      outcome: 'battery drain triggers RTH at T+20:00',
    },
    {
      atMs: minutes(25),
      action: { type: 'link_loss', drone: 'm30t', durationMs: 20_000 },
      outcome: 'link loss for 20 s at T+25:00',
    },
    {
      atMs: minutes(30),
      action: { type: 'freeze_stream', drone: 'm30t', streamId: 'thermal', durationMs: 40_000 },
      outcome: 'thermal stream frozen for 40 s at T+30:00',
    },
    {
      atMs: minutes(45),
      action: { type: 'spawn_bots' },
      outcome: 'chemical fire timeline complete at T+45:00',
    },
  ],
};
