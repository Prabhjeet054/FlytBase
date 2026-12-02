import { annotationFeatures } from '../annotations/annotationModel';
import {
  computeFreshness,
  formatAgeWords,
  destination,
  downwindDeg,
  isVersionedCategory,
  plumeCone,
  replacedAt,
  ringCentre,
  type WindReading,
  type AnnotationState,
  type DroneState,
  type IncidentState,
} from '@lir/shared';
import type { SiteFeature } from '../api';
import { clockTime, compassPoint } from './peopleModel';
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
  labels: MapFeature[];
  incidentArea: MapFeature[];
} {
  const active = annotations.filter((annotation) => annotation.status === 'active');
  const incidentIds = new Set(
    active.filter((annotation) => annotation.category === 'incident_area').map((item) => item.id),
  );
  const layers = annotationFeatures(active);
  const isIncidentArea = (feature: MapFeature) =>
    incidentIds.has(String(feature.properties.annotationId));
  return {
    zones: [...layers.areas, ...layers.lines].filter((feature) => !isIncidentArea(feature)),
    pins: layers.points,
    labels: layers.labels.filter((feature) => !isIncidentArea(feature)),
    incidentArea: layers.areas.filter(isIncidentArea),
  };
}

/** Superseded zone versions, drawn dashed grey with "replaced 02:57" when asked for. */
export function previousZoneFeatures(
  annotations: Record<string, AnnotationState>,
): { lines: MapFeature[]; labels: MapFeature[] } {
  const superseded = Object.values(annotations).filter(
    (annotation) => annotation.status === 'superseded' && isVersionedCategory(annotation.category),
  );
  const layers = annotationFeatures(superseded);
  const replaced = (id: unknown) => {
    const annotation = annotations[String(id)];
    const at = annotation ? replacedAt(annotations, annotation) : undefined;
    return at !== undefined ? `replaced ${clockTime(at)}` : 'replaced';
  };
  return {
    lines: [...layers.areas, ...layers.lines].map((feature) => ({
      ...feature,
      id: `previous:${feature.id}`,
    })),
    labels: layers.labels.map((feature) => ({
      ...feature,
      id: `previous:${feature.id}`,
      properties: { ...feature.properties, label: replaced(feature.properties.annotationId) },
    })),
  };
}

/** Wind arrow at the incident (pointing downwind) and the smoke plume estimate. */
export function windFeatures(input: {
  wind: WindReading | null;
  areaRing: ReadonlyArray<readonly number[]> | null;
  location?: { lat: number; lng: number };
  now: number;
}): { wind: MapFeature[]; plume: MapFeature[] } {
  const { wind } = input;
  if (!wind) return { wind: [], plume: [] };
  const centre = input.areaRing ? ringCentre(input.areaRing) : input.location;
  if (!centre) return { wind: [], plume: [] };
  const anchor = destination(centre, wind.fromDeg, 120);
  const age = formatAgeWords(Math.max(0, input.now - wind.capturedAt));
  const source = wind.source === 'manual' ? `set by hand ${age} ago` : `${wind.sourceLabel ?? 'drone'} · ${age}`;
  return {
    wind: [
      {
        id: 'wind',
        geometry: { type: 'Point', coordinates: [anchor.lng, anchor.lat] },
        properties: {
          downwindDeg: downwindDeg(wind),
          label: `Wind ${Math.round(wind.speedMps)} m/s from ${compassPoint(wind.fromDeg)} · ${source}`,
          source: wind.source,
        },
      },
    ],
    plume: input.areaRing
      ? [
          {
            id: 'plume',
            geometry: { type: 'Polygon', coordinates: [plumeCone(centre, wind) as [number, number][]] },
            properties: { label: 'Smoke plume estimate' },
          },
        ]
      : [],
  };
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
        properties: {
          label: item.kind,
          mediaId: item.id,
          kind: item.kind,
          hasHeading: item.headingDeg !== undefined ? 1 : 0,
          heading: item.headingDeg ?? 0,
          important: item.important ? 1 : 0,
          status: item.status ?? 'ready',
          nearestFeature: item.nearestFeature ?? '',
        },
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
