import type { BrowserContext } from '@playwright/test';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export async function setGeo(context: BrowserContext, lat: number, lng: number): Promise<void> {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new RangeError('Latitude must be between -90 and 90 degrees');
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new RangeError('Longitude must be between -180 and 180 degrees');
  }

  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: lat, longitude: lng });
}

export async function moveAlong(
  context: BrowserContext,
  path: readonly GeoPoint[],
  speed = 1.4,
): Promise<void> {
  if (path.length === 0) {
    throw new RangeError('Walking path must contain at least one point');
  }
  if (!Number.isFinite(speed) || speed <= 0) {
    throw new RangeError('Walking speed must be greater than zero meters per second');
  }

  await setGeo(context, path[0].lat, path[0].lng);
  for (let index = 1; index < path.length; index += 1) {
    const start = path[index - 1];
    const end = path[index];
    const durationMs = (distanceMeters(start, end) / speed) * 1000;
    const steps = Math.max(1, Math.ceil(durationMs / 1000));

    for (let step = 1; step <= steps; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, durationMs / steps));
      const progress = step / steps;
      await setGeo(
        context,
        start.lat + (end.lat - start.lat) * progress,
        start.lng + (end.lng - start.lng) * progress,
      );
    }
  }
}

function distanceMeters(start: GeoPoint, end: GeoPoint): number {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(end.lat - start.lat);
  const longitudeDelta = radians(end.lng - start.lng);
  const startLatitude = radians(start.lat);
  const endLatitude = radians(end.lat);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(startLatitude) * Math.cos(endLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
