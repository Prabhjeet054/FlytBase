import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { toEnu, type LatLng, type Vec3 } from '@lir/shared';
import { scenarioFire, scenarioGrowth, scenarioPeople, scenarioWind } from './worldScenario.js';

export const SITE_WIND_MPS = { east: 2.2, north: -3.4 };

export interface ScenePoly {
  id: string;
  kind: 'ground' | 'roof' | 'wall' | 'road' | 'vehicle' | 'fire' | 'smoke';
  points: Vec3[];
  heat: number;
}

export interface ScenePoint {
  id: string;
  kind: 'person' | 'hotspot';
  at: Vec3;
  radiusM: number;
  heat: number;
}

export interface SiteScene {
  origin: LatLng;
  polys: ScenePoly[];
  points: ScenePoint[];
  roofPerson: Vec3;
  fire: Vec3;
}

interface Feature {
  properties: { label: string; category: string };
  geometry:
    | { type: 'Polygon'; coordinates: number[][][] }
    | { type: 'LineString'; coordinates: number[][] }
    | { type: 'Point'; coordinates: number[] };
}

interface SiteFile {
  properties: { center: LatLng };
  bbox: [number, number, number, number];
  features: Feature[];
}

const HEIGHT_M: Record<string, number> = {
  warehouse: 14,
  building: 10,
  tank: 8,
  solvent: 6,
};

const site = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../server/seed/sites/chemical-site.geojson', import.meta.url)),
    'utf8',
  ),
) as SiteFile;

const origin = site.properties.center;
export const SITE_ORIGIN = origin;

function ring(coordinates: number[][]): Vec3[] {
  const unique = coordinates.slice(0, -1);
  return unique.map(([lng, lat]) => toEnu(origin, { lng: lng!, lat: lat! }));
}

function centroid(points: Vec3[], z: number): Vec3 {
  const sum = points.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), {
    x: 0,
    y: 0,
  });
  return { x: sum.x / points.length, y: sum.y / points.length, z };
}

function circle(center: Vec3, radius: number, z: number, count = 10): Vec3[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = (index / count) * Math.PI * 2;
    return {
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
      z,
    };
  });
}

function rect(center: Vec3, along: Vec3, length: number, width: number, z: number): Vec3[] {
  const span = Math.hypot(along.x, along.y) || 1;
  const ax = along.x / span;
  const ay = along.y / span;
  const px = -ay;
  const py = ax;
  const hl = length / 2;
  const hw = width / 2;
  return [
    { x: center.x + ax * hl + px * hw, y: center.y + ay * hl + py * hw, z },
    { x: center.x + ax * hl - px * hw, y: center.y + ay * hl - py * hw, z },
    { x: center.x - ax * hl - px * hw, y: center.y - ay * hl - py * hw, z },
    { x: center.x - ax * hl + px * hw, y: center.y - ay * hl + py * hw, z },
  ];
}

function feature(label: string): Feature {
  const found = site.features.find((item) => item.properties.label === label);
  if (!found) throw new Error(`Missing site feature ${label}`);
  return found;
}

function footprint(label: string): Vec3[] {
  const geometry = feature(label).geometry;
  if (geometry.type !== 'Polygon') throw new Error(`${label} is not a polygon`);
  return ring(geometry.coordinates[0]!);
}

const structures = site.features.flatMap((item) => {
  if (item.geometry.type !== 'Polygon') return [];
  const height = HEIGHT_M[item.properties.category];
  if (height === undefined) return [];
  return [{ label: item.properties.label, height, footprint: ring(item.geometry.coordinates[0]!) }];
});

const roads = site.features.flatMap((item) => {
  if (item.geometry.type !== 'LineString' || item.properties.category !== 'road') return [];
  return [{ label: item.properties.label, points: ring(item.geometry.coordinates) }];
});

const roofFootprint = footprint('Building B');
const roofPerson = centroid(roofFootprint, HEIGHT_M.building!);
const tank3 = centroid(footprint('Tank 3'), 0);
const fire = { x: tank3.x, y: tank3.y - 20, z: 0 };

function groundPoly(): ScenePoly {
  const [west, south, east, north] = site.bbox;
  const corners = [
    { lng: west, lat: south },
    { lng: east, lat: south },
    { lng: east, lat: north },
    { lng: west, lat: north },
  ].map((point) => toEnu(origin, point));
  return { id: 'ground', kind: 'ground', points: corners, heat: 0.15 };
}

const staticPolys: ScenePoly[] = [groundPoly()];
for (const structure of structures) {
  const roof = structure.footprint.map((point) => ({ ...point, z: structure.height }));
  const ground = structure.footprint.map((point) => ({ ...point, z: 0 }));
  staticPolys.push({ id: `roof:${structure.label}`, kind: 'roof', points: roof, heat: 0.32 });
  for (let index = 0; index < ground.length; index += 1) {
    const next = (index + 1) % ground.length;
    staticPolys.push({
      id: `wall:${structure.label}:${index}`,
      kind: 'wall',
      points: [ground[index]!, ground[next]!, roof[next]!, roof[index]!],
      heat: 0.36,
    });
  }
}
for (const road of roads) {
  for (let index = 0; index < road.points.length - 1; index += 1) {
    const start = road.points[index]!;
    const end = road.points[index + 1]!;
    staticPolys.push({
      id: `road:${road.label}:${index}`,
      kind: 'road',
      points: rect(
        { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z: 0.05 },
        { x: end.x - start.x, y: end.y - start.y, z: 0 },
        Math.hypot(end.x - start.x, end.y - start.y),
        7,
        0.05,
      ),
      heat: 0.22,
    });
  }
}

export function sceneAt(timeSec: number): SiteScene {
  const polys: ScenePoly[] = [...staticPolys];
  const west = roads[0]?.points ?? [];
  if (west.length >= 2) {
    const start = west[0]!;
    const end = west[west.length - 1]!;
    const along = { x: end.x - start.x, y: end.y - start.y, z: 0 };
    for (let index = 0; index < 2; index += 1) {
      const travel = (timeSec * 3 + index * 40) % Math.max(1, Math.hypot(along.x, along.y));
      const span = Math.hypot(along.x, along.y) || 1;
      polys.push({
        id: `vehicle:${index}`,
        kind: 'vehicle',
        points: rect(
          {
            x: start.x + (along.x / span) * travel,
            y: start.y + (along.y / span) * travel,
            z: 1.4,
          },
          along,
          4.6,
          2,
          1.4,
        ),
        heat: 0.55,
      });
    }
  }
  const firePoint = scenarioFire(fire);
  const wind = scenarioWind();
  const growth = scenarioGrowth(1 + Math.min(1.6, Math.max(0, timeSec) / 45));
  [4, 8, 13].forEach((radius, index) => {
    const wobble = 1 + 0.14 * Math.sin(timeSec * 9 + index);
    polys.push({
      id: `fire:${index}`,
      kind: 'fire',
      points: circle(
        firePoint,
        radius * growth * (index === 0 ? 1 : wobble),
        0.4 + index * 0.3,
        12,
      ),
      heat: 0.82 + index * 0.06 + 0.08 * Math.sin(timeSec * 17 + index),
    });
  });
  polys.push({
    id: 'smoke:roof',
    kind: 'smoke',
    points: circle(roofPerson, 14, roofPerson.z + 4, 12),
    heat: 0.2,
  });
  for (let index = 0; index < 3; index += 1) {
    const age = (timeSec + (index + 1) * 6) % 24;
    polys.push({
      id: `smoke:drift:${index}`,
      kind: 'smoke',
      points: circle(
        {
          x: firePoint.x + wind.east * age,
          y: firePoint.y + wind.north * age,
          z: 6 + age * 0.8,
        },
        8 + age * 0.35,
        6 + age * 0.8,
        10,
      ),
      heat: 0.2,
    });
  }
  const points: ScenePoint[] = [
    { id: 'person:roof', kind: 'person', at: roofPerson, radiusM: 1.3, heat: 0.96 },
    {
      id: 'person:ground',
      kind: 'person',
      at: { x: firePoint.x + 10, y: firePoint.y - 4, z: 1.6 },
      radiusM: 0.8,
      heat: 0.93,
    },
    {
      id: 'hotspot:0',
      kind: 'hotspot',
      at: { x: firePoint.x - 16, y: firePoint.y + 6, z: 0.4 },
      radiusM: 1.6,
      heat: 0.84,
    },
    {
      id: 'hotspot:1',
      kind: 'hotspot',
      at: { x: firePoint.x + 18, y: firePoint.y + 2, z: 0.4 },
      radiusM: 1.4,
      heat: 0.78,
    },
    ...scenarioPeople(),
  ];
  return { origin, polys, points, roofPerson, fire: firePoint };
}

export function poseAbove(
  point: Vec3,
  patch: Partial<{ altM: number; fovHDeg: number; fovVDeg: number }> = {},
) {
  const latLng = {
    lng: origin.lng + point.x / (111_320 * Math.cos((origin.lat * Math.PI) / 180)),
    lat: origin.lat + point.y / 111_320,
  };
  return {
    ...latLng,
    altM: patch.altM ?? 80,
    headingDeg: 0,
    gimbalPitchDeg: -90,
    gimbalYawDeg: 0,
    fovHDeg: patch.fovHDeg ?? 50,
    fovVDeg: patch.fovVDeg ?? 32,
    zoom: 1,
  };
}
