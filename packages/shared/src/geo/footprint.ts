import type { LatLng } from '../schemas/primitives.js';

/** Same flat-earth scale the simulator uses to step the aircraft. */
export const METERS_PER_DEG_LAT = 111_320;

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Pose shared by the map footprint and the simulator camera. Pitch -90 looks straight down. */
export interface CameraPose {
  lat: number;
  lng: number;
  altM: number;
  headingDeg: number;
  gimbalPitchDeg: number;
  gimbalYawDeg: number;
  fovHDeg: number;
  fovVDeg: number;
  zoom: number;
}

export interface CameraBasis {
  eye: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  tanH: number;
  tanV: number;
}

export interface ImagePoint {
  x: number;
  y: number;
  depthM: number;
}

const IMAGE_CORNERS: ReadonlyArray<readonly [number, number]> = [
  [-1, 1],
  [1, 1],
  [1, -1],
  [-1, -1],
];

export function metersPerDegLng(lat: number): number {
  return METERS_PER_DEG_LAT * Math.max(0.1, Math.cos((lat * Math.PI) / 180));
}

export function toEnu(origin: LatLng, point: LatLng, upM = 0): Vec3 {
  return {
    x: (point.lng - origin.lng) * metersPerDegLng(origin.lat),
    y: (point.lat - origin.lat) * METERS_PER_DEG_LAT,
    z: upM,
  };
}

export function fromEnu(origin: LatLng, eastM: number, northM: number): LatLng {
  return {
    lng: origin.lng + eastM / metersPerDegLng(origin.lat),
    lat: origin.lat + northM / METERS_PER_DEG_LAT,
  };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

function halfTan(fovDeg: number, zoom: number): number {
  return Math.tan((fovDeg * Math.PI) / 360) / Math.max(zoom, 1e-3);
}

export function cameraBasis(pose: CameraPose, enuOrigin: LatLng): CameraBasis {
  const azimuth = ((pose.headingDeg + pose.gimbalYawDeg) * Math.PI) / 180;
  const pitch = (pose.gimbalPitchDeg * Math.PI) / 180;
  const forward = normalize({
    x: Math.sin(azimuth) * Math.cos(pitch),
    y: Math.cos(azimuth) * Math.cos(pitch),
    z: Math.sin(pitch),
  });
  const right = normalize({ x: Math.cos(azimuth), y: -Math.sin(azimuth), z: 0 });
  return {
    eye: toEnu(enuOrigin, pose, pose.altM),
    forward,
    right,
    up: normalize(cross(right, forward)),
    tanH: halfTan(pose.fovHDeg, pose.zoom),
    tanV: halfTan(pose.fovVDeg, pose.zoom),
  };
}

function rayDirection(basis: CameraBasis, ndcX: number, ndcY: number): Vec3 {
  return normalize({
    x: basis.forward.x + basis.right.x * ndcX * basis.tanH + basis.up.x * ndcY * basis.tanV,
    y: basis.forward.y + basis.right.y * ndcX * basis.tanH + basis.up.y * ndcY * basis.tanV,
    z: basis.forward.z + basis.right.z * ndcX * basis.tanH + basis.up.z * ndcY * basis.tanV,
  });
}

/** Ground intersection of an image ray. ndc is -1..1, y positive toward the top of the image. */
export function groundHit(
  basis: CameraBasis,
  ndcX: number,
  ndcY: number,
  groundZ = 0,
): Vec3 | null {
  const direction = rayDirection(basis, ndcX, ndcY);
  if (direction.z >= -1e-6) return null;
  const distance = (groundZ - basis.eye.z) / direction.z;
  if (distance <= 0) return null;
  return {
    x: basis.eye.x + direction.x * distance,
    y: basis.eye.y + direction.y * distance,
    z: groundZ,
  };
}

/**
 * Ground quadrilateral in image order: top-left, top-right, bottom-right, bottom-left.
 * Returns null when a corner ray misses the ground.
 */
export function cameraFootprint(pose: CameraPose, enuOrigin?: LatLng): LatLng[] | null {
  const origin = enuOrigin ?? { lat: pose.lat, lng: pose.lng };
  const basis = cameraBasis(pose, origin);
  const corners: LatLng[] = [];
  for (const [ndcX, ndcY] of IMAGE_CORNERS) {
    const hit = groundHit(basis, ndcX, ndcY);
    if (!hit) return null;
    corners.push(fromEnu(origin, hit.x, hit.y));
  }
  return corners;
}

export const cameraGroundFootprint = cameraFootprint;

/**
 * Inverse of projectEnu: an image point (x right, y down, each 0..1) to a ground coordinate.
 * Returns null when the ray misses the ground.
 */
export function imagePointToGround(pose: CameraPose, x: number, y: number): LatLng | null {
  const origin = { lat: pose.lat, lng: pose.lng };
  const hit = groundHit(cameraBasis(pose, origin), x * 2 - 1, 1 - y * 2);
  if (!hit) return null;
  return fromEnu(origin, hit.x, hit.y);
}

export function projectEnu(
  basis: CameraBasis,
  point: Vec3,
  width: number,
  height: number,
): ImagePoint | null {
  const relative = {
    x: point.x - basis.eye.x,
    y: point.y - basis.eye.y,
    z: point.z - basis.eye.z,
  };
  const camX = dot(relative, basis.right);
  const camY = dot(relative, basis.up);
  const camZ = dot(relative, basis.forward);
  if (camZ <= 0.05 || basis.tanH <= 0 || basis.tanV <= 0) return null;
  const ndcX = camX / camZ / basis.tanH;
  const ndcY = camY / camZ / basis.tanV;
  return {
    x: (ndcX * 0.5 + 0.5) * width,
    y: (0.5 - ndcY * 0.5) * height,
    depthM: camZ,
  };
}
