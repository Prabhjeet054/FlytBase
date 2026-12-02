import { useEffect, useRef, useState } from 'react';
import { dronesSeeingPoint, type AnnotationState, type FreshnessState } from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { getSite, type LatLng, type SiteFeature, type SiteFeatureCollection } from '../api';
import { useFreshness, useViewerOffline } from '../hooks/useFreshness';
import { serverNow, useRealtimeStore } from '../realtime';
import { DetectionMapLayer } from './DetectionMapLayer';
import { DroneMapLayer } from './DroneMapLayer';
import { Icon } from './Icon';
import { FreshnessMarkerVisual } from './MapMarkerVisual';
import { seenNowLabel, type DroneMapPosition } from './droneMapModel';
import { project, unproject } from './mapProject';

const contours = [
  'M-20 112C72 79 82 183 177 164S291 81 371 128s89 88 199 36',
  'M-25 145C73 107 99 218 188 193S300 112 379 154s94 84 207 29',
  'M-35 181C75 142 111 253 203 226S314 145 392 185s101 81 205 23',
  'M-30 221C72 177 126 288 218 258S326 177 408 219s104 76 192 14',
  'M-25 260C70 216 141 324 236 293S340 213 425 257s106 69 175 6',
  'M58 25c25 87 85 81 75 153s-37 88 12 137 84 46 77 113',
  'M303-24c-16 76 49 90 34 159s-67 106-23 165 91 61 74 126',
  'M460-20c-18 83 54 94 36 162s-77 108-29 167 92 66 77 124',
];

export interface ParticipantMapPosition {
  id: string;
  displayName: string;
  lat: number;
  lng: number;
  source: 'gps' | 'manual';
  capturedAt?: number;
  receivedAt?: number;
  sourceConnected?: boolean;
  freshness?: FreshnessState;
  ageMs?: number | null;
  isLastKnown?: boolean;
}

export type { DroneMapPosition };

interface MapCanvasProps {
  siteId?: string;
  incidentId?: string;
  sessionToken?: string | null;
  location?: LatLng;
  interactive?: boolean;
  onLocationChange?: (location: LatLng) => void;
  onMapVisible?: () => void;
  participantPositions?: ParticipantMapPosition[];
  dronePositions?: DroneMapPosition[];
  onSelectDrone?: (droneId: string) => void;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
  manualPlacementEnabled?: boolean;
  onManualPosition?: (position: LatLng) => void;
}

const defaultBounds: SiteFeatureCollection['bbox'] = [-121.902, 37.398, -121.898, 37.402];

export default function MapCanvas({
  siteId,
  incidentId,
  sessionToken,
  location,
  interactive = false,
  onLocationChange,
  onMapVisible,
  participantPositions = [],
  dronePositions = [],
  onSelectDrone,
  onSendToParamedics,
  manualPlacementEnabled = false,
  onManualPosition,
}: MapCanvasProps) {
  const longPressTimer = useRef<number | null>(null);
  const [inspect, setInspect] = useState<LatLng | null>(null);
  const incidentState = useRealtimeStore((state) => state.incidentState);
  useFreshness('dronePosition', {
    exists: inspect !== null,
    capturedAt: inspect ? serverNow() : undefined,
    receivedAt: inspect ? serverNow() : undefined,
  });
  const siteQuery = useQuery({
    queryKey: ['site', siteId, incidentId],
    queryFn: () => getSite(siteId ?? '', incidentId, sessionToken),
    enabled: Boolean(siteId),
    staleTime: 300_000,
    retry: false,
  });
  useEffect(() => {
    onMapVisible?.();
  }, [onMapVisible]);
  const site = siteQuery.data;
  const bounds = site?.bbox ?? fallbackBounds(location);
  const pointFromPointer = (event: { clientX: number; clientY: number; currentTarget: HTMLDivElement }) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const width = rect.width || 1;
    const height = rect.height || 1;
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / height));
    return unproject(x, y, bounds);
  };
  const chooseLocation = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-drone-marker], [data-map-annotation], [data-detection-pin], [data-ground-pick]')) return;
    const point = pointFromPointer(event);
    if (interactive && onLocationChange) {
      onLocationChange(point);
      return;
    }
    setInspect(point);
  };
  const chooseCenter = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.key === 'Enter' || event.key === ' ') && interactive && onLocationChange) {
      event.preventDefault();
      onLocationChange({
        lat: (bounds[1] + bounds[3]) / 2,
        lng: (bounds[0] + bounds[2]) / 2,
      });
    }
  };
  const stopLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  const startLongPress = (event: PointerEvent<HTMLDivElement>) => {
    if (!manualPlacementEnabled || !onManualPosition) return;
    stopLongPress();
    const { clientX, clientY, currentTarget } = event;
    longPressTimer.current = window.setTimeout(() => {
      const rect = currentTarget.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
      onManualPosition({
        lat: bounds[3] - y * (bounds[3] - bounds[1]),
        lng: bounds[0] + x * (bounds[2] - bounds[0]),
      });
      longPressTimer.current = null;
    }, 650);
  };
  const showDemoContent = !siteId && !location;

  return (
    <div
      className={`map-canvas ${interactive ? 'map-canvas-interactive' : ''}`}
      onClick={chooseLocation}
      onKeyDown={chooseCenter}
      onPointerDown={startLongPress}
      onPointerUp={stopLongPress}
      onPointerCancel={stopLongPress}
      onPointerLeave={stopLongPress}
      onContextMenu={(event) => {
        if (manualPlacementEnabled) event.preventDefault();
      }}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={interactive ? 'Incident location map. Activate to place the marker.' : undefined}
    >
      <div className="map-graticule" />
      <svg
        className="map-contours"
        viewBox="0 0 540 440"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {contours.map((contour) => (
          <path d={contour} key={contour} />
        ))}
        <path
          className="map-river"
          d="M-20 345c72-65 117-37 167-89s58-92 115-87 60 49 113 40 77-73 185-63"
        />
        <path className="map-road" d="M60 440c31-97 46-126 130-157s108-25 149-88 63-98 123-135" />
      </svg>
      {site && (
        <svg
          className="map-site-layer"
          viewBox="0 0 540 440"
          preserveAspectRatio="none"
          role="img"
          aria-label={`Shared site layer: ${site.properties.name}`}
        >
          <title>{site.properties.name}</title>
          {site.features.map((feature, index) => (
            <SiteFeatureShape
              feature={feature}
              key={`${feature.properties.label}-${index}`}
              bounds={bounds}
            />
          ))}
        </svg>
      )}
      {siteQuery.error && (
        <div className="map-site-error" role="alert">
          Could not load the shared site layer: {siteQuery.error.message}
        </div>
      )}
      {site && (
        <div className="map-site-chip">
          <Icon name="layers" size={14} /> Shared site layer · {site.properties.name}
        </div>
      )}
      {showDemoContent && (
        <>
          <div className="map-sector-label">
            SEARCH SECTOR 03 <span>ACTIVE</span>
          </div>
          <div className="map-distance distance-one">0.5 km</div>
          <div className="map-distance distance-two">1 km</div>
          <span className="map-coordinate coordinate-top">34°08′18″ N</span>
          <span className="map-coordinate coordinate-bottom">117°43′16″ W</span>
          <div className="map-boundary">
            <span className="boundary-point boundary-point-a" />
            <span className="boundary-point boundary-point-b" />
            <span className="boundary-point boundary-point-c" />
            <span className="boundary-point boundary-point-d" />
          </div>
          <div className="map-waypoint waypoint-alpha">
            <span className="waypoint-pulse">
              <Icon name="people" size={16} />
            </span>
            <span>TEAM ALPHA</span>
          </div>
          <div className="map-waypoint waypoint-bravo">
            <span className="waypoint-pulse waypoint-bravo-icon">
              <Icon name="people" size={15} />
            </span>
            <span>TEAM BRAVO</span>
          </div>
          <div className="map-waypoint waypoint-drone">
            <span className="waypoint-pulse waypoint-drone-icon">
              <Icon name="drone" size={16} />
            </span>
            <span>
              UAV 02 <i>LIVE</i>
            </span>
          </div>
          <div className="map-center-crosshair">
            <span>+</span>
          </div>
        </>
      )}
      {location && (
        <svg
          className="map-incident-layer"
          viewBox="0 0 540 440"
          preserveAspectRatio="none"
          aria-label={`Incident location ${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}`}
          role="img"
        >
          <g transform={`translate(${project(location.lng, location.lat, bounds).join(' ')})`}>
            <circle className="incident-marker-halo" r="20" />
            <circle className="incident-marker-point" r="8" />
            <path className="incident-marker-cross" d="M-14 0h28M0-14v28" />
            <text className="incident-marker-label" x="14" y="-12">
              INCIDENT
            </text>
          </g>
        </svg>
      )}
      {participantPositions.length > 0 && (
        <svg
          className="map-participant-layer"
          viewBox="0 0 540 440"
          preserveAspectRatio="none"
          role="img"
          aria-label="Responder locations"
        >
          {participantPositions.map((participant) => {
            const [x, y] = project(participant.lng, participant.lat, bounds);
            return (
              <LiveFreshnessMarker
                key={participant.id}
                kind="participantPosition"
                baseClass={`participant-map-marker participant-map-marker-${participant.source}`}
                label={participant.displayName}
                capturedAt={participant.capturedAt}
                receivedAt={participant.receivedAt}
                sourceConnected={participant.sourceConnected}
                freshness={participant.freshness}
                ageMs={participant.ageMs}
                isLastKnown={participant.isLastKnown}
                x={x}
                y={y}
              />
            );
          })}
        </svg>
      )}
      <MapAnnotations
        annotations={Object.values(incidentState.annotations)}
        bounds={bounds}
        onInspect={setInspect}
      />
      <DroneMapLayer drones={dronePositions} bounds={bounds} onSelectDrone={onSelectDrone} />
      {!interactive && (
        <DetectionMapLayer
          drones={incidentState.drones}
          annotations={incidentState.annotations}
          features={site?.features ?? []}
          bounds={bounds}
          gateFallback={location}
          onSendToParamedics={onSendToParamedics}
        />
      )}
      {inspect && (
        <div
          className="map-seen-popup"
          role="status"
          style={{
            left: `${(project(inspect.lng, inspect.lat, bounds)[0] / 540) * 100}%`,
            top: `${(project(inspect.lng, inspect.lat, bounds)[1] / 440) * 100}%`,
          }}
        >
          <p>{seenNowLabel(dronesSeeingPoint(incidentState, inspect.lat, inspect.lng, serverNow()))}</p>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              setInspect(null);
            }}
          >
            Close
          </button>
        </div>
      )}
      {showDemoContent && (
        <>
          <div className="map-live-chip">
            <span className="live-dot" /> Map data current
          </div>
          <div className="map-attribution">FIELD/LINK · TOPOGRAPHIC VIEW</div>
        </>
      )}
      {!showDemoContent && (
        <div className="map-attribution">FIELD/LINK · SHARED OPERATIONAL MAP</div>
      )}
    </div>
  );
}

function LiveFreshnessMarker({
  kind,
  baseClass,
  label,
  capturedAt,
  receivedAt,
  sourceConnected,
  freshness: explicitFreshness,
  ageMs: explicitAgeMs,
  isLastKnown: explicitLastKnown,
  x,
  y,
}: {
  kind: 'participantPosition' | 'dronePosition';
  baseClass: string;
  label: string;
  capturedAt?: number;
  receivedAt?: number;
  sourceConnected?: boolean;
  freshness?: FreshnessState;
  ageMs?: number | null;
  isLastKnown?: boolean;
  x: number;
  y: number;
}) {
  const viewerOffline = useViewerOffline();
  const hasTimestamps = capturedAt !== undefined || receivedAt !== undefined;
  const computed = useFreshness(
    kind,
    hasTimestamps
      ? {
          capturedAt: capturedAt ?? receivedAt,
          receivedAt: receivedAt ?? capturedAt,
          sourceConnected: sourceConnected ?? true,
          exists: true,
        }
      : { exists: false },
  );

  const rawFreshness = hasTimestamps ? computed.state : (explicitFreshness ?? 'live');
  const freshness: FreshnessState =
    viewerOffline && rawFreshness !== 'unavailable' ? 'disconnected' : rawFreshness;
  const ageMs = hasTimestamps ? computed.ageMs : (explicitAgeMs ?? null);
  const isLastKnown =
    explicitLastKnown ?? (freshness === 'disconnected' || sourceConnected === false);

  return (
    <FreshnessMarkerVisual
      baseClass={baseClass}
      label={label}
      freshness={freshness}
      ageMs={ageMs}
      capturedAt={capturedAt ?? receivedAt}
      isLastKnown={isLastKnown}
      x={x}
      y={y}
    />
  );
}

function SiteFeatureShape({
  feature,
  bounds,
}: {
  feature: SiteFeature;
  bounds: SiteFeatureCollection['bbox'];
}) {
  const geometry = feature.geometry;
  const points =
    geometry.type === 'Point'
      ? [geometry.coordinates]
      : geometry.type === 'LineString'
        ? geometry.coordinates
        : geometry.coordinates[0];
  const anchor = feature.properties.labelPosition
    ? { lng: feature.properties.labelPosition[0], lat: feature.properties.labelPosition[1] }
    : points.reduce(
        (total, [lng, lat]) => ({
          lng: total.lng + lng / points.length,
          lat: total.lat + lat / points.length,
        }),
        { lng: 0, lat: 0 },
      );
  const projected = points.map(([lng, lat]) => project(lng, lat, bounds));
  const [offsetX, offsetY] = feature.properties.labelOffset ?? [0, -6];

  return (
    <g className={`site-feature site-feature-${feature.properties.category}`}>
      {geometry.type === 'Point' && (
        <circle className="site-feature-point" cx={projected[0][0]} cy={projected[0][1]} r="4" />
      )}
      {geometry.type === 'LineString' && (
        <polyline points={projected.map((point) => point.join(',')).join(' ')} />
      )}
      {geometry.type === 'Polygon' && (
        <polygon points={projected.map((point) => point.join(',')).join(' ')} />
      )}
      <text
        className="site-feature-label"
        x={project(anchor.lng, anchor.lat, bounds)[0] + offsetX}
        y={project(anchor.lng, anchor.lat, bounds)[1] + offsetY}
      >
        {feature.properties.label}
      </text>
    </g>
  );
}

function fallbackBounds(location?: LatLng): SiteFeatureCollection['bbox'] {
  if (!location) return defaultBounds;
  const delta = 0.002;
  return [location.lng - delta, location.lat - delta, location.lng + delta, location.lat + delta];
}

function MapAnnotations({
  annotations,
  bounds,
  onInspect,
}: {
  annotations: AnnotationState[];
  bounds: SiteFeatureCollection['bbox'];
  onInspect: (point: LatLng) => void;
}) {
  const active = annotations.filter((annotation) => annotation.status === 'active');
  if (active.length === 0) return null;
  return (
    <svg
      className="map-annotation-layer"
      viewBox="0 0 540 440"
      preserveAspectRatio="none"
      aria-label="Map annotations"
    >
      {active.map((annotation) => {
        const anchor = annotationAnchor(annotation);
        if (!anchor) return null;
        const [x, y] = project(anchor.lng, anchor.lat, bounds);
        return (
          <g
            key={annotation.id}
            className="map-annotation"
            data-map-annotation={annotation.id}
            onClick={(event) => {
              event.stopPropagation();
              onInspect(anchor);
            }}
          >
            <circle className="map-annotation-hit" cx={x} cy={y} r="16" />
            <text className="map-annotation-label" x={x + 10} y={y - 8}>
              {annotation.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function annotationAnchor(annotation: AnnotationState): LatLng | null {
  const geometry = annotation.geometry;
  if (geometry.type === 'Point') {
    return { lng: geometry.coordinates[0], lat: geometry.coordinates[1] };
  }
  if (geometry.type === 'LineString') {
    const mid = geometry.coordinates[Math.floor(geometry.coordinates.length / 2)];
    return mid ? { lng: mid[0], lat: mid[1] } : null;
  }
  if (geometry.type === 'Polygon') {
    const ring = geometry.coordinates[0] ?? [];
    if (ring.length === 0) return null;
    return {
      lng: ring.reduce((sum, pair) => sum + pair[0], 0) / ring.length,
      lat: ring.reduce((sum, pair) => sum + pair[1], 0) / ring.length,
    };
  }
  return null;
}
