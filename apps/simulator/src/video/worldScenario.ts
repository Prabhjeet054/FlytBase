import { toEnu, type LatLng, type Vec3 } from '@lir/shared';
import type { ScenePoint } from './world.js';

const state = {
  windEast: 2.2,
  windNorth: -3.4,
  fire: null as Vec3 | null,
  growth: 1,
  people: [] as ScenePoint[],
};

export function scenarioWind(): { east: number; north: number } {
  return { east: state.windEast, north: state.windNorth };
}

export function scenarioFire(fallback: Vec3): Vec3 {
  return state.fire ?? fallback;
}

export function scenarioGrowth(base: number): number {
  return base * state.growth;
}

export function scenarioPeople(): ScenePoint[] {
  return state.people;
}

export function setScenarioWind(east: number, north: number): void {
  state.windEast = east;
  state.windNorth = north;
}

export function setScenarioFire(origin: LatLng, lat: number, lng: number): void {
  state.fire = toEnu(origin, { lat, lng });
}

export function setScenarioGrowth(scale: number): void {
  state.growth = Math.max(0.2, scale);
}

export function addScenarioPerson(
  origin: LatLng,
  id: string,
  lat: number,
  lng: number,
  upM: number,
): void {
  state.people = [
    ...state.people.filter((person) => person.id !== id),
    {
      id,
      kind: 'person',
      at: { ...toEnu(origin, { lat, lng }), z: upM },
      radiusM: 1.2,
      heat: 0.96,
    },
  ];
}

export function resetScenarioWorld(): void {
  state.windEast = 2.2;
  state.windNorth = -3.4;
  state.fire = null;
  state.growth = 1;
  state.people = [];
}
