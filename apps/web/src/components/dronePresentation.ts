import { haversineMeters, pointInPolygon, type DroneState, type PolygonGeometry } from '@lir/shared';
import type { SiteFeature } from '../api';

export type DronePhase = 'flying' | 'hovering' | 'rth' | 'landed' | 'link_lost';

const PHASE_LABEL: Record<DronePhase, string> = {
  flying: 'Flying',
  hovering: 'Hovering',
  rth: 'RTH',
  landed: 'Landed',
  link_lost: 'Link lost',
};

export function phaseLabel(phase: DronePhase): string {
  return PHASE_LABEL[phase];
}

export function prettifyFieldKey(key: string): string {
  const spaced = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
  if (!spaced) return key;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function formatTelemetryNumber(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return '—';
  if (unit === '%') return String(Math.round(value));
  if (Number.isInteger(value)) return String(value);
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2;
  return String(Number(value.toFixed(digits)));
}

export function formatTelemetryValue(value: number | string | boolean | null, unit?: string): string {
  if (value === null) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') {
    const text = formatTelemetryNumber(value, unit);
    return unit ? `${text} ${unit}` : text;
  }
  return unit ? `${value} ${unit}` : value;
}

export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function dronePhase(input: {
  status?: string;
  flightMode?: string | null;
  linkLost?: boolean;
  linkRestoredAfterLoss?: boolean;
}): DronePhase {
  if (input.linkLost && !input.linkRestoredAfterLoss) return 'link_lost';
  const mode = (input.flightMode ?? '').toLowerCase();
  const status = (input.status ?? '').toLowerCase();
  if (status === 'disconnected' || status === 'offline' || mode === 'link_lost') return 'link_lost';
  if (mode.includes('rth') || status === 'rth' || status === 'returning') return 'rth';
  if (
    mode === 'landed' ||
    mode === 'landing' ||
    mode === 'docked' ||
    status === 'landed' ||
    status === 'docked'
  ) {
    return 'landed';
  }
  if (mode === 'hover' || mode === 'hovering' || mode === 'loiter') return 'hovering';
  return 'flying';
}

export function describeActivity(phase: DronePhase, flightMode: string | null, feature: string | null): string {
  if (phase === 'link_lost') return 'Link lost';
  if (phase === 'rth') return 'Returning to dock';
  const place = feature ?? 'the site';
  const mode = (flightMode ?? '').toLowerCase();
  if (mode === 'orbit' || mode === 'orbiting') return `Orbiting ${feature ?? 'the site'}`;
  if (phase === 'hovering') return `Hovering over ${place}`;
  if (phase === 'landed') return feature ? `Landed at ${feature}` : 'Landed';
  return feature ? `Flying near ${feature}` : 'Flying';
}

export function statusChip(input: {
  phase: DronePhase;
  ageSec?: number;
  etaSec?: number | null;
}): string | null {
  if (input.phase === 'rth') {
    if (input.etaSec !== undefined && input.etaSec !== null && Number.isFinite(input.etaSec)) {
      return `Returning to dock in ${formatClock(input.etaSec)}`;
    }
    return 'Returning to dock';
  }
  if (input.phase === 'link_lost' && input.ageSec !== undefined) {
    return `Link lost ${formatClock(input.ageSec)}`;
  }
  return null;
}

export function nearestSiteFeature(
  features: readonly SiteFeature[],
  lat: number,
  lng: number,
): string | null {
  const inside = features.filter(
    (feature) =>
      feature.geometry.type === 'Polygon' &&
      pointInPolygon({ lat, lng }, feature.geometry as PolygonGeometry),
  );
  const containing = inside.sort((a, b) => ringArea(a) - ringArea(b))[0];
  if (containing) return containing.properties.label;
  let best: { label: string; meters: number } | null = null;
  for (const feature of features) {
    const point = featureAnchor(feature);
    if (!point) continue;
    const meters = haversineMeters({ lat, lng }, point);
    if (!best || meters < best.meters) best = { label: feature.properties.label, meters };
  }
  return best && best.meters <= 120 ? best.label : null;
}

export function describeCamera(input: {
  headingDeg: number | null;
  gimbalPitchDeg: number | null;
  feature: string | null;
}): string {
  if (input.headingDeg === null && input.gimbalPitchDeg === null) return '—';
  const compass = input.headingDeg === null ? null : compassLabel(input.headingDeg);
  const pitch =
    input.gimbalPitchDeg === null
      ? null
      : input.gimbalPitchDeg <= -75
        ? 'straight down'
        : input.gimbalPitchDeg < -15
          ? 'angled down'
          : 'toward the horizon';
  if (compass && input.feature) {
    return `Points ${compass} toward ${input.feature}${pitch ? `, ${pitch}` : ''}`;
  }
  if (compass && pitch) return `Points ${compass}, ${pitch}`;
  if (compass) return `Points ${compass}`;
  return pitch ?? '—';
}

export function numericField(
  telemetry: Record<string, { value: number | string | boolean | null }>,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const value = telemetry[key]?.value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  const match = Object.entries(telemetry).find(([key, field]) => {
    return keys.some((candidate) => key.toLowerCase() === candidate.toLowerCase()) && typeof field.value === 'number';
  });
  return typeof match?.[1].value === 'number' ? match[1].value : null;
}

export function batterySummary(
  telemetry: Record<string, { value: number | string | boolean | null; unit?: string }>,
): string {
  const preferred = ['battery_pct', 'battery', 'batteryPercent', 'battery_percent'];
  for (const key of preferred) {
    const field = telemetry[key];
    if (field && typeof field.value === 'number') {
      return field.unit === '%' || !field.unit ? `${Math.round(field.value)}%` : formatTelemetryValue(field.value, field.unit);
    }
  }
  const fuzzy = Object.entries(telemetry).find(
    ([key, field]) => /battery/i.test(key) && field.value !== null,
  );
  return fuzzy ? formatTelemetryValue(fuzzy[1].value, fuzzy[1].unit) : '—';
}

export function linkFlags(realtime: DroneState | undefined): {
  linkLost: boolean;
  linkRestoredAfterLoss: boolean;
} {
  const warnings = realtime?.warnings ?? [];
  const lost = warnings.filter((warning) => warning.name === 'link_lost').at(-1);
  const restored = warnings.filter((warning) => warning.name === 'link_restored').at(-1);
  if (!lost) return { linkLost: realtime?.streamState === 'disconnected', linkRestoredAfterLoss: false };
  return {
    linkLost: true,
    linkRestoredAfterLoss: Boolean(restored && restored.occurredAt >= lost.occurredAt),
  };
}

export function linkLostAgeSec(realtime: DroneState | undefined, nowMs: number): number {
  const lost = realtime?.warnings.filter((warning) => warning.name === 'link_lost').at(-1);
  const since = lost?.occurredAt ?? realtime?.streamStateUpdatedAt ?? nowMs;
  return (nowMs - since) / 1000;
}

export function textField(
  telemetry: Record<string, { value: number | string | boolean | null }>,
  keys: readonly string[],
): string | null {
  for (const key of keys) {
    const value = telemetry[key]?.value;
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function compassLabel(headingDeg: number): string {
  const names = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const index = Math.round((((headingDeg % 360) + 360) % 360) / 45) % 8;
  return names[index] ?? 'north';
}

function featureAnchor(feature: SiteFeature): { lat: number; lng: number } | null {
  const geometry = feature.geometry;
  if (geometry.type === 'Point') {
    return { lng: geometry.coordinates[0], lat: geometry.coordinates[1] };
  }
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates;
  if (!ring || ring.length === 0) return null;
  const count = geometry.type === 'Polygon' ? Math.max(1, ring.length - 1) : ring.length;
  let lng = 0;
  let lat = 0;
  for (let index = 0; index < count; index += 1) {
    lng += ring[index]![0];
    lat += ring[index]![1];
  }
  return { lng: lng / count, lat: lat / count };
}

function ringArea(feature: SiteFeature): number {
  if (feature.geometry.type !== 'Polygon') return Number.POSITIVE_INFINITY;
  const ring = feature.geometry.coordinates[0] ?? [];
  let sum = 0;
  for (let index = 0; index < ring.length - 1; index += 1) {
    const current = ring[index]!;
    const next = ring[index + 1]!;
    sum += current[0] * next[1] - next[0] * current[1];
  }
  return Math.abs(sum / 2);
}
