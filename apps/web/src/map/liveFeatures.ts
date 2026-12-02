import {
  computeFreshness,
  formatAgeWords,
  type AnnotationState,
  type DroneState,
  type IncidentState,
} from '@lir/shared';
import type { SiteFeature } from '../api';
import type { ParticipantMapPosition } from '../components/MapCanvas';
import { recentTrail, type DroneMapPosition } from '../components/droneMapModel';
import { detectionLabel, lookingAtPlace } from '../components/liveViewModel';
import type { MapFeature } from './featureDiff';

export function peopleFeatures(
  people: readonly ParticipantMapPosition[],
  now: number,
  viewerConnected: boolean,
): MapFeature[] {
  return people.map((person) => {
    const freshness = computeFreshness({
      kind: 'participantPosition',
      capturedAt: person.capturedAt,
      receivedAt: person.receivedAt,
      now,
      sourceConnected: person.sourceConnected ?? true,
      viewerConnected,
      exists: true,
    });
    const manual = person.source === 'manual';
    const setAgo =
      manual && person.capturedAt !== undefined
        ? ` · set by hand ${formatAgeWords(now - person.capturedAt)} ago`
        : '';
    return {
      id: person.id,
      geometry: { type: 'Point', coordinates: [person.lng, person.lat] },
      properties: {
        participantId: person.id,
        label: `${person.displayName}${setAgo}`,
        manual: manual ? 1 : 0,
        freshness: freshness.state,
      },
      freshness: freshness.state,
    };
  });
}

export function cameraFeatures(drones: readonly DroneMapPosition[], now: number): MapFeature[] {
  return drones.flatMap((drone) => {
    const corners = drone.footprint;
    if (!corners || corners.length < 3) return [];
    const ring = corners.map((corner) => [corner.lng, corner.lat] as [number, number]);
    const first = ring[0];
    if (first) ring.push(first);
    const freshness = computeFreshness({
      kind: 'droneTelemetry',
      capturedAt: drone.cameraCapturedAt ?? drone.capturedAt,
      receivedAt: drone.cameraReceivedAt ?? drone.receivedAt,
      now,
      sourceConnected: drone.sourceConnected ?? true,
      exists: true,
    });
    return [
      {
        id: drone.id,
        geometry: { type: 'Polygon', coordinates: [ring] },
        properties: { color: drone.color ?? '#38bdf8', label: drone.name },
        freshness: freshness.state,
      },
    ];
  });
}

export function trailFeatures(drones: readonly DroneMapPosition[], now: number): MapFeature[] {
  return drones.flatMap((drone) => {
    const points = recentTrail(drone.trail, now);
    if (points.length < 2) return [];
    return [
      {
        id: `${drone.id}:trail`,
        geometry: {
          type: 'LineString',
          coordinates: points.map((point) => [point.lng, point.lat]),
        },
        properties: { color: drone.color ?? '#38bdf8' },
      },
    ];
  });
}

export function zoneFeatures(annotations: readonly AnnotationState[]): {
  zones: MapFeature[];
  pins: MapFeature[];
  incidentArea: MapFeature[];
} {
  const zones: MapFeature[] = [];
  const pins: MapFeature[] = [];
  const incidentArea: MapFeature[] = [];
  for (const annotation of annotations) {
    if (annotation.status !== 'active') continue;
    const feature = annotationFeature(annotation);
    if (!feature) continue;
    if (annotation.category === 'incident_area') incidentArea.push(feature);
    else if (feature.geometry.type === 'Point') pins.push(feature);
    else zones.push(feature);
  }
  return { zones, pins, incidentArea };
}

export function messagePins(messages: IncidentState['messages']): MapFeature[] {
  return Object.values(messages).flatMap((message) => {
    const lat = message.context?.lat;
    const lng = message.context?.lng;
    if (lat === undefined || lng === undefined) return [];
    return [
      {
        id: `message:${message.id}`,
        geometry: { type: 'Point', coordinates: [lng, lat] },
        properties: { label: message.body.slice(0, 80) },
      },
    ];
  });
}

export function mediaFeatures(media: IncidentState['media']): MapFeature[] {
  return Object.values(media).flatMap((item) => {
    if (item.lat === undefined || item.lng === undefined) return [];
    return [
      {
        id: `media:${item.id}`,
        geometry: { type: 'Point', coordinates: [item.lng, item.lat] },
        properties: { label: item.kind },
      },
    ];
  });
}

export function detectionPins(
  drones: Record<string, DroneState>,
  features: readonly SiteFeature[],
): Array<{ id: string; droneId: string; lat: number; lng: number; label: string }> {
  return Object.values(drones).flatMap((drone) =>
    drone.warnings
      .filter((warning) => warning.name === 'detection' && warning.detection)
      .slice(-8)
      .map((warning) => {
        const detection = warning.detection!;
        const place = lookingAtPlace(features, detection.lat, detection.lng);
        return {
          id: `${drone.id}:${warning.seq}`,
          droneId: drone.id,
          lat: detection.lat,
          lng: detection.lng,
          label: detectionLabel({ ...detection, ...(place ? { place } : {}) }),
        };
      }),
  );
}

export function incidentPoint(lat: number, lng: number): MapFeature {
  return {
    id: 'incident',
    geometry: { type: 'Point', coordinates: [lng, lat] },
    properties: { label: 'INCIDENT' },
  };
}

function annotationFeature(annotation: AnnotationState): MapFeature | null {
  const geometry = annotation.geometry;
  if (annotation.kind === 'circle' && geometry.type === 'Point') {
    const radius = annotation.style?.radiusM ?? 40;
    const lng = geometry.coordinates[0] ?? 0;
    const lat = geometry.coordinates[1] ?? 0;
    return {
      id: annotation.id,
      geometry: { type: 'Polygon', coordinates: [circleRing(lng, lat, radius)] },
      properties: { label: annotation.label, color: annotation.style?.color ?? '#38bdf8' },
    };
  }
  if (geometry.type === 'Point') {
    return {
      id: annotation.id,
      geometry: {
        type: 'Point',
        coordinates: [geometry.coordinates[0] ?? 0, geometry.coordinates[1] ?? 0],
      },
      properties: { label: annotation.label },
    };
  }
  if (geometry.type === 'LineString') {
    return {
      id: annotation.id,
      geometry: {
        type: 'LineString',
        coordinates: geometry.coordinates.map((position) => [position[0] ?? 0, position[1] ?? 0]),
      },
      properties: { label: annotation.label, color: annotation.style?.color ?? '#38bdf8' },
    };
  }
  return {
    id: annotation.id,
    geometry: {
      type: 'Polygon',
      coordinates: geometry.coordinates.map((ring) =>
        ring.map((position) => [position[0] ?? 0, position[1] ?? 0] as [number, number]),
      ),
    },
    properties: { label: annotation.label, color: annotation.style?.color ?? '#38bdf8' },
  };
}

function circleRing(lng: number, lat: number, radiusM: number): [number, number][] {
  const ring: [number, number][] = [];
  const latScale = radiusM / 111_320;
  const lngScale = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let step = 0; step <= 24; step += 1) {
    const angle = (step / 24) * Math.PI * 2;
    ring.push([lng + Math.sin(angle) * lngScale, lat + Math.cos(angle) * latScale]);
  }
  return ring;
}

/** Short GPS track per person (last five minutes), oldest point first. */
export function personTrailFeatures(
  trails: Record<string, ReadonlyArray<{ lat: number; lng: number; capturedAt: number }>>,
  people: ReadonlyArray<{ id: string }>,
  now: number,
  keepMs: number,
): MapFeature[] {
  const visible = new Set(people.map((person) => person.id));
  return Object.entries(trails).flatMap(([participantId, points]) => {
    if (!visible.has(participantId)) return [];
    const recent = points.filter((point) => now - point.capturedAt <= keepMs);
    if (recent.length < 2) return [];
    return [
      {
        id: `trail:${participantId}`,
        geometry: {
          type: 'LineString',
          coordinates: recent.map((point) => [point.lng, point.lat]),
        },
        properties: {
          participantId,
          points: recent.length,
          from: recent[0]!.capturedAt,
          to: recent[recent.length - 1]!.capturedAt,
        },
      },
    ];
  });
}
