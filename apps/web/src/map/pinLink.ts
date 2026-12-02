import type { LatLng } from '@lir/shared';

export function formatPin(point: LatLng): string {
  return `${point.lat.toFixed(5)},${point.lng.toFixed(5)}`;
}

export function pinFromSearch(search: string): LatLng | null {
  const raw = new URLSearchParams(search).get('pin');
  if (!raw) return null;
  const [latText, lngText] = raw.split(',');
  const lat = Number(latText);
  const lng = Number(lngText);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

export function pinShareLink(href: string, point: LatLng): string {
  const url = new URL(href);
  url.searchParams.set('pin', formatPin(point));
  return url.toString();
}

export function rememberPin(point: LatLng): void {
  const url = new URL(window.location.href);
  url.searchParams.set('pin', formatPin(point));
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}
