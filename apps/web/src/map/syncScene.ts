import { currentWind, type IncidentState, type LatLng } from '@lir/shared';
import type { SiteFeature } from '../api';
import type { DroneMapPosition } from '../components/droneMapModel';
import {
  cameraFeatures,
  incidentPoint,
  mediaFeatures,
  messagePins,
  personTrailFeatures,
  previousZoneFeatures,
  windFeatures,
  trailFeatures,
  zoneFeatures,
} from './liveFeatures';
import type { MapController } from './mapController';
import { paintDetectionMarker, paintDroneMarker } from './markerElements';
import {
  CLUSTER_BELOW_ZOOM,
  clusterFeatures,
  clusterTeams,
  personFeatures,
  type MapPerson,
} from './peopleModel';
import { classifySite } from './siteLayers';

export function syncScene(input: {
  map: MapController;
  features: readonly SiteFeature[];
  incident: IncidentState;
  people: readonly MapPerson[];
  zoom: number;
  showPersonTrails: boolean;
  trailIds?: ReadonlySet<string>;
  drones: readonly DroneMapPosition[];
  personTrails?: Record<string, ReadonlyArray<{ lat: number; lng: number; capturedAt: number }>>;
  personTrailKeepMs?: number;
  location?: LatLng;
  now: number;
  viewerConnected: boolean;
  showDrones: boolean;
  showPins: boolean;
  pins: Array<{ id: string; droneId: string; lat: number; lng: number; label: string }>;
  requestTargets?: Array<{ id: string; lat: number; lng: number; label: string }>;
  pick: { lat: number; lng: number; label: string } | null;
  nodes: Map<string, HTMLElement>;
  onSelectDrone?: (droneId: string) => void;
  onSelectPin: (id: string) => void;
}): void {
  const site = classifySite(input.features);
  const zones = zoneFeatures(Object.values(input.incident.annotations));
  input.map.sync('site-structures', site.structures);
  input.map.sync('site-roads', site.roads);
  input.map.sync('site-labels', site.labels);
  input.map.sync('site-icons', site.icons);
  const grouped =
    input.zoom < CLUSTER_BELOW_ZOOM
      ? clusterTeams(input.people, input.now, input.viewerConnected)
      : { clusters: [], loose: input.people };
  const drawn = personFeatures(grouped.loose, input.now, input.viewerConnected);
  input.map.sync('people', drawn.people);
  input.map.sync('people-accuracy', drawn.accuracy);
  input.map.sync('people-clusters', clusterFeatures(grouped.clusters));
  const trailPeople = input.showPersonTrails
    ? input.people
    : input.people.filter((person) => input.trailIds?.has(person.id));
  input.map.sync(
    'people-trails',
    personTrailFeatures(
      input.personTrails ?? {},
      trailPeople,
      input.now,
      input.personTrailKeepMs ?? 5 * 60_000,
    ),
  );
  input.map.sync('cameras', cameraFeatures(input.drones, input.now));
  input.map.sync('trails', trailFeatures(input.drones, input.now));
  input.map.sync('zones', zones.zones);
  input.map.sync('zone-labels', zones.labels);
  const previous = previousZoneFeatures(input.incident.annotations);
  input.map.sync('previous-zones', previous.lines);
  input.map.sync('previous-zone-labels', previous.labels);
  const area = Object.values(input.incident.annotations).find(
    (annotation) => annotation.category === 'incident_area' && annotation.status === 'active',
  );
  const areaRing =
    area && area.geometry.type === 'Polygon' ? (area.geometry.coordinates[0] ?? null) : null;
  const manual = input.incident.incident?.wind;
  const wind = windFeatures({
    wind: currentWind({ drones: input.incident.drones, manual }),
    areaRing,
    location: input.location,
    now: input.now,
  });
  input.map.sync('wind', wind.wind);
  input.map.sync('plume', wind.plume);
  input.map.sync('pins', [...zones.pins, ...messagePins(input.incident.messages)]);
  input.map.sync('media', mediaFeatures(input.incident.media));
  input.map.sync('incident-area', zones.incidentArea);
  input.map.sync(
    'incident',
    input.location ? [incidentPoint(input.location.lat, input.location.lng)] : [],
  );
  const keep = new Set<string>();
  if (input.showDrones) {
    for (const drone of input.drones) {
      const id = `drone:${drone.id}`;
      const node = paintDroneMarker(
        input.nodes.get(id) ?? null,
        drone,
        input.now,
        input.viewerConnected,
        input.onSelectDrone,
      );
      input.nodes.set(id, node);
      input.map.placeMarker(id, drone.lng, drone.lat, node);
      keep.add(id);
    }
  }
  if (input.showPins) {
    for (const pin of input.pins) {
      const id = `pin:${pin.id}`;
      const node = paintDetectionMarker(
        (input.nodes.get(id) as HTMLButtonElement | null) ?? null,
        pin.label,
        () => input.onSelectPin(pin.id),
      );
      input.nodes.set(id, node);
      input.map.placeMarker(id, pin.lng, pin.lat, node);
      keep.add(id);
    }
  }
  for (const target of input.requestTargets ?? []) {
    const id = `request:${target.id}`;
    const node = input.nodes.get(id) ?? document.createElement('span');
    node.className = 'map-request-target';
    node.dataset.requestTarget = target.id;
    node.setAttribute('role', 'img');
    node.setAttribute('aria-label', target.label);
    node.title = target.label;
    input.nodes.set(id, node);
    input.map.placeMarker(id, target.lng, target.lat, node);
    keep.add(id);
  }
  if (input.pick) {
    const node = input.nodes.get('pulse') ?? document.createElement('span');
    node.className = 'map-point-pulse';
    node.dataset.groundPick = 'true';
    node.dataset.lat = String(input.pick.lat);
    node.dataset.lng = String(input.pick.lng);
    node.setAttribute('aria-label', input.pick.label);
    input.nodes.set('pulse', node);
    input.map.placeMarker('pulse', input.pick.lng, input.pick.lat, node);
    keep.add('pulse');
  }
  input.map.dropMarkers(keep);
}
