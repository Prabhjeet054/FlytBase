import { formatAge, type FreshnessState } from '@lir/shared';
import type { SiteFeatureCollection } from '../api';
import { useFreshness, useViewerOffline } from '../hooks/useFreshness';
import { serverNow } from '../realtime';
import {
  altitudeLabel,
  lastViewLabel,
  recentTrail,
  ringCentre,
  type DroneMapPosition,
} from './droneMapModel';
import { MAP_HEIGHT, MAP_WIDTH, project } from './mapProject';

export function DroneMapLayer({
  drones,
  bounds,
  onSelectDrone,
}: {
  drones: DroneMapPosition[];
  bounds: SiteFeatureCollection['bbox'];
  onSelectDrone?: (droneId: string) => void;
}) {
  if (drones.length === 0) return null;
  return (
    <>
      <svg
        className="map-drone-layer"
        viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Aircraft locations"
      >
        {drones.map((drone) => (
          <DroneFootprint key={drone.id} drone={drone} bounds={bounds} />
        ))}
        {drones.map((drone) => (
          <DroneTrail key={`${drone.id}-trail`} drone={drone} bounds={bounds} />
        ))}
      </svg>
      <div className="map-drone-pins">
        {drones.map((drone) => (
          <DronePin
            key={drone.id}
            drone={drone}
            bounds={bounds}
            onSelectDrone={onSelectDrone}
          />
        ))}
      </div>
    </>
  );
}

function DroneTrail({
  drone,
  bounds,
}: {
  drone: DroneMapPosition;
  bounds: SiteFeatureCollection['bbox'];
}) {
  useFreshness('dronePosition', sampleOf(drone));
  const trail = recentTrail(drone.trail, serverNow());
  if (trail.length < 2) return null;
  const color = drone.color ?? '#38bdf8';
  return (
    <g className="drone-trail" data-drone-trail={drone.id}>
      {trail.slice(1).map((point, index) => {
        const previous = trail[index];
        if (!previous) return null;
        const [x1, y1] = project(previous.lng, previous.lat, bounds);
        const [x2, y2] = project(point.lng, point.lat, bounds);
        const opacity = 0.12 + 0.78 * ((index + 1) / (trail.length - 1));
        return (
          <line
            key={`${point.capturedAt}-${index}`}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={color}
            strokeOpacity={opacity}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        );
      })}
    </g>
  );
}

function DroneFootprint({
  drone,
  bounds,
}: {
  drone: DroneMapPosition;
  bounds: SiteFeatureCollection['bbox'];
}) {
  const freshness = useFreshness('droneTelemetry', cameraSample(drone));
  const corners = drone.footprint;
  if (!corners || corners.length < 3) return null;
  const points = corners
    .map((corner) => project(corner.lng, corner.lat, bounds).join(','))
    .join(' ');
  const centre = ringCentre(corners);
  const [cx, cy] = project(centre.lng, centre.lat, bounds);
  const [dx, dy] = project(drone.lng, drone.lat, bounds);
  const stale = freshness.state === 'stale' || freshness.state === 'disconnected';
  const color = stale ? '#94a3b8' : (drone.color ?? '#38bdf8');
  return (
    <g
      className={stale ? 'drone-footprint drone-footprint-stale' : 'drone-footprint'}
      data-drone-footprint={drone.id}
      data-footprint-freshness={freshness.state}
    >
      <polygon points={points} fill={color} fillOpacity={stale ? 0.12 : 0.28} stroke={color} />
      <line x1={dx} y1={dy} x2={cx} y2={cy} stroke={color} />
      {stale && (
        <text className="drone-footprint-age" x={cx} y={cy}>
          {lastViewLabel(freshness.ageMs ?? 0)}
        </text>
      )}
    </g>
  );
}

function DronePin({
  drone,
  bounds,
  onSelectDrone,
}: {
  drone: DroneMapPosition;
  bounds: SiteFeatureCollection['bbox'];
  onSelectDrone?: (droneId: string) => void;
}) {
  const viewerOffline = useViewerOffline();
  const freshness = useFreshness('dronePosition', sampleOf(drone));
  const state: FreshnessState = viewerOffline ? 'disconnected' : freshness.state;
  const [x, y] = project(drone.lng, drone.lat, bounds);
  const hollow = drone.isLastKnown || state === 'disconnected' || state === 'unavailable';
  const age =
    state === 'stale'
      ? formatAge(freshness.ageMs ?? drone.ageMs ?? 0)
      : hollow
        ? formatAge(freshness.ageMs ?? drone.ageMs ?? 0)
        : null;
  return (
    <div
      className="drone-map-pin"
      style={{ left: `${(x / MAP_WIDTH) * 100}%`, top: `${(y / MAP_HEIGHT) * 100}%` }}
    >
      <button
        type="button"
        className={[
          'drone-map-hit',
          'freshness-marker',
          `freshness-marker-${state}`,
          hollow ? 'freshness-marker-hollow' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-drone-marker={drone.id}
        data-freshness={state}
        aria-label={`${drone.name}, ${altitudeLabel(drone.altM)}, heading ${Math.round(drone.headingDeg ?? 0)} degrees`}
        onClick={(event) => {
          event.stopPropagation();
          onSelectDrone?.(drone.id);
        }}
      >
        <span
          className="drone-map-icon"
          style={{ transform: `rotate(${drone.headingDeg ?? 0}deg)`, color: drone.color }}
          aria-hidden="true"
        >
          <svg viewBox="0 0 24 24">
            <path d="M12 2 L20 21 L12 16 L4 21 Z" />
          </svg>
        </span>
        {state === 'disconnected' && <span className="drone-map-slash" aria-hidden="true" />}
      </button>
      <span className="drone-map-readout">
        <strong>{drone.name}</strong>
        <small>{altitudeLabel(drone.altM)}</small>
        {age && <small className="marker-age-tag">{state === 'stale' ? age : `${age} ago`}</small>}
      </span>
    </div>
  );
}

function sampleOf(drone: DroneMapPosition) {
  const hasTimestamps = drone.capturedAt !== undefined || drone.receivedAt !== undefined;
  return hasTimestamps
    ? {
        capturedAt: drone.capturedAt ?? drone.receivedAt,
        receivedAt: drone.receivedAt ?? drone.capturedAt,
        sourceConnected: drone.sourceConnected ?? true,
        exists: true,
      }
    : { exists: false };
}

function cameraSample(drone: DroneMapPosition) {
  const capturedAt = drone.cameraCapturedAt ?? drone.capturedAt;
  const receivedAt = drone.cameraReceivedAt ?? drone.receivedAt;
  if (capturedAt === undefined && receivedAt === undefined) return { exists: false };
  return {
    capturedAt: capturedAt ?? receivedAt,
    receivedAt: receivedAt ?? capturedAt,
    sourceConnected: drone.sourceConnected ?? true,
    exists: Boolean(drone.footprint),
  };
}
