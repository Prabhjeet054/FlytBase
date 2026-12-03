import { useEffect, useMemo, useRef, useState } from 'react';
import {
  areaIncluding,
  canEditAnnotation,
  currentWind,
  dronesSeeingPoint,
  hotspotsOutsideArea,
  splitSearchArea,
  isVersionedCategory,
  zoneVersions,
  type AnnotationState,
  type LatLng,
} from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import 'maplibre-gl/dist/maplibre-gl.css';
import { getSite } from '../api';
import type { ParticipantMapPosition } from '../components/MapCanvas';
import type { DroneMapPosition } from '../components/droneMapModel';
import { directionsFromGate, gatePoint, lookingAtPlace } from '../components/liveViewModel';
import { seenNowLabel } from '../components/droneMapModel';
import { onMapFocus } from './mapFocus';
import { askDrone } from '../droneRequests/askDrone';
import { setGroundPick, useGroundPick } from '../components/liveViewSelection';
import { useFreshness, useViewerOffline } from '../hooks/useFreshness';
import { getNavigatorConnection } from '../realtime/quality';
import { PERSON_TRAIL_KEEP_MS, serverNow, useRealtimeStore } from '../realtime';
import type { MapContextAction } from './contextActions';
import { detectionPins } from './liveFeatures';
import { loadMapPrefs, saveMapPrefs, type MapPrefs } from './layerPrefs';
import { mapConfig } from './mapConfig';
import { satelliteStyle } from './incidentStyle';
import { mountMap, type MapController } from './mapController';
import { MapChrome } from './MapChrome';
import { pinFromSearch, rememberPin } from './pinLink';
import { syncScene } from './syncScene';
import { loadStreetsStyle } from './streetsStyle';
import { incidentTileUrls, prefetchMapTiles, shouldPrefetchTiles } from './tilePrefetch';
import { useInjectedParticipants } from './useInjectedParticipants';
import { PeopleFilterBar } from './PeopleFilterBar';
import { AnnotationCard } from '../annotations/AnnotationCard';
import { AnnotationComposer, type AnnotationDraft } from '../annotations/AnnotationComposer';
import { annotationPoint, siteFeatureRing } from '../annotations/annotationModel';
import { TOOL_FOR_KIND, type DrawResult, type DrawTool } from '../annotations/drawTypes';
import { zoneReceiptRows } from '../annotations/ZoneChangeBanner';
import { HotspotSuggestionCard, WindControl } from '../annotations/IncidentAreaTools';
import { SectorAssignForm, SectorBoard, useSectorCoverage } from '../annotations/SectorTools';
import { KnowledgeList } from '../annotations/SiteKnowledge';
import type { MapFeature } from './featureDiff';
import { AnnotationDrawer } from '../annotations/terraDraw';
import { Icon } from '../components/Icon';
import { PersonCard } from './PersonCard';
import {
  EMPTY_PEOPLE_FILTER,
  filterPeople,
  type MapPerson,
  type PeopleFilter,
} from './peopleModel';

const PERSON_LAYERS = ['people-circles', 'people-codes', 'people-labels', 'people-heading'];
const LIVE_CAMERA_LAYERS = ['live-camera-ring', 'live-camera-cone'];
const CLUSTER_LAYERS = ['people-cluster-circles', 'people-cluster-labels'];
const ANNOTATION_LAYERS = [
  'pin-circles',
  'pin-glyphs',
  'zone-line',
  'zone-fill',
  'incident-area-line',
  'incident-area-fill',
];
const SITE_LAYERS = ['site-fill', 'site-line'];

export type AnnotationSubmitResult =
  { ok: true } | { ok: false; message: string; overlap?: number[][][][] };

export interface IncidentMapProps {
  siteId?: string;
  incidentId?: string;
  sessionToken?: string | null;
  location?: LatLng;
  onMapVisible?: () => void;
  /** On-scene participants (remote participants are excluded by the caller). */
  people?: MapPerson[];
  /** This viewer's own position, for distance and bearing on person cards. */
  viewerPosition?: LatLng | null;
  onMessagePerson?: (participantId: string) => void;
  onAskDroneWatch?: (participantId: string) => void;
  onRequestLiveView?: (participantId: string) => void;
  onOpenLiveView?: (shareId: string) => void;
  dronePositions?: DroneMapPosition[];
  onSelectDrone?: (droneId: string) => void;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
  onMarkPlace?: (input: { lat: number; lng: number; label: string }) => void;
  onManualPosition?: (position: LatLng) => void;
  onSharePoint?: (position: LatLng) => void;
  onAskDroneLook?: (position: LatLng) => void;
  /** Open drone requests, drawn for the drone team. */
  requestTargets?: Array<{ id: string; lat: number; lng: number; label: string }>;
  /** This viewer's role, for which annotation categories they may draw. */
  viewerRole?: string;
  viewerParticipantId?: string;
  teams?: readonly string[];
  participantNames?: Record<string, string>;
  onSubmitAnnotation?: (draft: AnnotationDraft) => Promise<AnnotationSubmitResult>;
  onDiscussAnnotation?: (input: { callsign?: string; label: string }) => void;
  onSetWind?: (wind: { speedMps: number; fromDeg: number }) => Promise<string | null>;
}

/** Hotspots seen in the last 10 minutes can prompt an incident area update. */
const HOTSPOT_WINDOW_MS = 10 * 60_000;

export default function IncidentMap(props: IncidentMapProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapController | null>(null);
  const suppressClick = useRef(false);
  const markerNodes = useRef(new Map<string, HTMLElement>());
  const fitted = useRef(false);
  const prefetched = useRef(false);
  const streetTiles = useRef(mapConfig.streetsTiles);
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const [ready, setReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<MapPrefs>(() => loadMapPrefs(window.localStorage));
  const [menuOpen, setMenuOpen] = useState(false);
  const [followHeading, setFollowHeading] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    lat: number;
    lng: number;
  } | null>(null);
  const [seen, setSeen] = useState<{ x: number; y: number; label: string } | null>(null);
  const [selectedPin, setSelectedPin] = useState<string | null>(null);
  const [directions, setDirections] = useState<string | null>(null);
  const incident = useRealtimeStore((state) => state.incidentState);
  const personTrails = useRealtimeStore((state) => state.personTrails);
  const quality = useRealtimeStore((state) => state.quality);
  const offline = useViewerOffline();
  useFreshness('participantPosition', { exists: false });
  const pick = useGroundPick();
  const injectedRaw = useInjectedParticipants();
  const injectedPeople = useMemo(
    () => (injectedRaw ? injectedRaw.map(fromInjected) : null),
    [injectedRaw],
  );
  const [zoom, setZoom] = useState(16);
  const [peopleFilter, setPeopleFilter] = useState<PeopleFilter>(EMPTY_PEOPLE_FILTER);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(null);
  const [trailIds, setTrailIds] = useState<ReadonlySet<string>>(() => new Set());
  const drawerRef = useRef<AnnotationDrawer | null>(null);
  const drawCancel = useRef<(() => void) | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [knowledgeMode, setKnowledgeMode] = useState(false);
  const [knowledgeListOpen, setKnowledgeListOpen] = useState(false);
  const [drawTool, setDrawTool] = useState<DrawTool | null>(null);
  const [drawn, setDrawn] = useState<DrawResult | null>(null);
  const [annotationError, setAnnotationError] = useState<string | null>(null);
  const [annotationBusy, setAnnotationBusy] = useState(false);
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);
  const [editingBase, setEditingBase] = useState<AnnotationState | null>(null);
  const [dismissedHotspots, setDismissedHotspots] = useState<ReadonlySet<string>>(() => new Set());
  const [hotspotBusy, setHotspotBusy] = useState(false);
  const [overlap, setOverlap] = useState<number[][][][] | null>(null);
  const [boardOpen, setBoardOpen] = useState(false);
  const coverage = useSectorCoverage(props.incidentId, props.sessionToken);
  const siteQuery = useQuery({
    queryKey: ['site', props.siteId, props.incidentId],
    queryFn: () => getSite(props.siteId ?? '', props.incidentId, props.sessionToken),
    enabled: Boolean(props.siteId),
    staleTime: 300_000,
    retry: false,
  });
  const features = siteQuery.data?.features ?? [];
  const pins = detectionPins(incident.drones, features);
  const activePin = pins.find((pin) => pin.id === selectedPin) ?? null;

  useEffect(() => {
    props.onMapVisible?.();
  }, [props.onMapVisible]);

  useEffect(() => {
    const pin = pinFromSearch(window.location.search);
    if (pin) setGroundPick({ ...pin, droneId: 'shared-point', label: 'Shared point' });
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    const center = props.location ?? { lng: -121.9, lat: 37.4 };
    const observer = new ResizeObserver(() => mapRef.current?.resize());
    observer.observe(canvas);
    void loadStreetsStyle(mapConfig).then((loaded) => {
      if (cancelled) return;
      streetTiles.current = loaded.tiles;
      try {
        const style = prefs.base === 'satellite' ? satelliteStyle(mapConfig) : loaded.style;
        mapRef.current = mountMap(canvas, mapConfig, center, style, loaded.style, prefs.base);
        setReady(true);
      } catch (error) {
        setMapError(error instanceof Error ? error.message : 'Map unavailable');
      }
    });
    return () => {
      cancelled = true;
      observer.disconnect();
      drawerRef.current?.destroy();
      drawerRef.current = null;
      mapRef.current?.destroy();
      mapRef.current = null;
    };
    // The map is created once. Base-style changes go through setBase.
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    setZoom(map.getZoom());
    return map.onZoom(setZoom);
  }, [ready]);

  // Chips in messages and lists ask the map to show a place.
  useEffect(() => {
    if (!ready) return;
    return onMapFocus((focus) => {
      mapRef.current?.flyTo(focus.lng, focus.lat, focus.zoom);
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.dataset.focusLat = focus.lat.toFixed(6);
        canvas.dataset.focusLng = focus.lng.toFixed(6);
        if (focus.annotationId) canvas.dataset.focusedAnnotation = focus.annotationId;
        else delete canvas.dataset.focusedAnnotation;
      }
    });
  }, [ready]);

  function closeComposer() {
    drawCancel.current?.();
    drawCancel.current = null;
    setComposerOpen(false);
    setEditingBase(null);
    setKnowledgeMode(false);
    setOverlap(null);
    setDrawTool(null);
    setDrawn(null);
    setAnnotationError(null);
    rootRef.current?.removeAttribute('data-drawing');
  }

  function pickTool(tool: DrawTool) {
    drawCancel.current?.();
    drawCancel.current = null;
    setDrawn(null);
    setAnnotationError(null);
    setDrawTool(tool);
    rootRef.current?.setAttribute('data-drawing', tool);
    if (tool === 'feature') return;
    const map = mapRef.current;
    if (!map) return;
    drawerRef.current ??= new AnnotationDrawer(map.rawMap());
    const session = drawerRef.current.start(tool);
    drawCancel.current = session.cancel;
    void session.result.then((result) => {
      if (!result) return;
      drawCancel.current = null;
      rootRef.current?.removeAttribute('data-drawing');
      setDrawn(result);
    });
  }

  async function submitAnnotation(draft: AnnotationDraft) {
    if (!props.onSubmitAnnotation) return;
    setAnnotationBusy(true);
    setAnnotationError(null);
    setOverlap(null);
    try {
      const { split, ...single } = draft;
      const drafts =
        split && draft.geometry.type === 'Polygon'
          ? splitSearchArea(draft.geometry.coordinates[0] ?? [], split.count, split.mode).map(
              (ring) => ({
                ...single,
                geometry: { type: 'Polygon' as const, coordinates: [ring] },
              }),
            )
          : [single];
      for (const item of drafts) {
        const result = await props.onSubmitAnnotation(item);
        if (!result.ok) {
          setAnnotationError(result.message);
          if (result.overlap) setOverlap(result.overlap);
          return;
        }
      }
      closeComposer();
    } finally {
      setAnnotationBusy(false);
    }
  }

  const selectedAnnotation = selectedAnnotationId
    ? (incident.annotations[selectedAnnotationId] ?? null)
    : null;
  const viewerRole = props.viewerRole ?? 'field';
  const isCommand = viewerRole === 'owner' || viewerRole === 'commander';
  const incidentArea = Object.values(incident.annotations).find(
    (annotation) => annotation.category === 'incident_area' && annotation.status === 'active',
  );
  const areaRing =
    incidentArea?.geometry.type === 'Polygon'
      ? (incidentArea.geometry.coordinates[0] ?? null)
      : null;
  const wind = currentWind({ drones: incident.drones, manual: incident.incident?.wind });
  const roads = features.flatMap((feature) =>
    feature.geometry.type === 'LineString' && typeof feature.properties.label === 'string'
      ? [
          {
            label: feature.properties.label,
            coordinates: feature.geometry.coordinates as number[][],
          },
        ]
      : [],
  );
  const hotspot = isCommand
    ? hotspotsOutsideArea(incident.drones, incidentArea, serverNow() - HOTSPOT_WINDOW_MS).find(
        (item) => !dismissedHotspots.has(`${item.droneId}:${item.seq}`),
      )
    : undefined;

  async function acceptHotspot() {
    if (!hotspot || !incidentArea || !areaRing || !props.onSubmitAnnotation) return;
    setHotspotBusy(true);
    try {
      const result = await props.onSubmitAnnotation({
        kind: 'polygon',
        category: 'incident_area',
        label: incidentArea.label,
        geometry: { type: 'Polygon', coordinates: [areaIncluding(areaRing, hotspot)] },
        severity: (incidentArea.severity ?? 'caution') as 'info' | 'caution' | 'critical',
        supersedesId: incidentArea.id,
      });
      if (result.ok) {
        setDismissedHotspots(
          (current) => new Set([...current, `${hotspot.droneId}:${hotspot.seq}`]),
        );
      }
    } finally {
      setHotspotBusy(false);
    }
  }
  const canChangeSelected = Boolean(
    selectedAnnotation &&
    selectedAnnotation.status === 'active' &&
    isVersionedCategory(selectedAnnotation.category) &&
    props.viewerParticipantId &&
    canEditAnnotation(viewerRole, props.viewerParticipantId, selectedAnnotation),
  );

  const allPeople = injectedPeople ?? props.people ?? [];
  const now = serverNow();
  const shownPeople = filterPeople(allPeople, peopleFilter, now, !offline);
  const selectedPerson = allPeople.find((person) => person.id === selectedPersonId) ?? null;

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setBase(prefs.base);
    map.setLayers(prefs.layers);
    saveMapPrefs(window.localStorage, prefs);
  }, [prefs, ready]);

  useEffect(() => {
    const map = mapRef.current;
    const site = siteQuery.data;
    if (!map || !ready || !site || fitted.current) return;
    fitted.current = true;
    if (pick) return;
    map.fitBounds(site.bbox);
  }, [pick, ready, siteQuery.data]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    syncScene({
      map,
      features,
      incident,
      people: shownPeople,
      zoom,
      showPersonTrails: prefs.layers.personTrails,
      trailIds,
      drones: props.dronePositions ?? [],
      personTrails,
      personTrailKeepMs: PERSON_TRAIL_KEEP_MS,
      location: props.location,
      now: serverNow(),
      viewerConnected: !offline,
      showDrones: prefs.layers.drones,
      showPins: prefs.layers.pins,
      pins,
      requestTargets: props.requestTargets ?? [],
      pick,
      nodes: markerNodes.current,
      onSelectDrone: props.onSelectDrone,
      onSelectPin: (id) => {
        setSelectedPin(id);
        setDirections(null);
      },
    });
  }, [
    features,
    incident,
    shownPeople,
    zoom,
    trailIds,
    prefs.layers.personTrails,
    offline,
    personTrails,
    pick,
    pins,
    prefs.layers.drones,
    prefs.layers.pins,
    props,
    ready,
  ]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.sync(
      'live-cameras',
      Object.values(incident.liveShares).flatMap((share) => {
        const position = incident.participants[share.participantId]?.position;
        if (share.status !== 'active' || share.source !== 'phone' || !position) return [];
        return [
          {
            id: `live:${share.shareId}`,
            geometry: { type: 'Point' as const, coordinates: [position.lng, position.lat] },
            properties: {
              shareId: share.shareId,
              participantId: share.participantId,
              heading: position.headingDeg ?? 0,
            },
          },
        ];
      }),
    );
  }, [incident.liveShares, incident.participants, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const cells: MapFeature[] = coverage.flatMap((row) =>
      row.coveredCells.map(([lng, lat], index) => ({
        id: `cell:${row.annotationId}:${index}`,
        geometry: { type: 'Point' as const, coordinates: [lng, lat] },
        properties: { sector: row.callsign },
      })),
    );
    map.sync('coverage', cells);
    const unvisited: MapFeature[] = coverage
      .filter((row) => row.coverage === 0)
      .flatMap((row) => {
        const sector = incident.annotations[row.annotationId];
        if (!sector || sector.geometry.type !== 'Polygon') return [];
        return [
          {
            id: `unvisited:${row.annotationId}`,
            geometry: {
              type: 'LineString' as const,
              coordinates: (sector.geometry.coordinates[0] ?? []).map(
                (position) => [position[0] ?? 0, position[1] ?? 0] as [number, number],
              ),
            },
            properties: { sector: row.callsign },
          },
        ];
      });
    map.sync('sector-unvisited', unvisited);
    map.sync(
      'sector-overlap',
      (overlap ?? []).map((polygon, index) => ({
        id: `overlap:${index}`,
        geometry: {
          type: 'Polygon' as const,
          coordinates: polygon.map((ring) =>
            ring.map((position) => [position[0] ?? 0, position[1] ?? 0] as [number, number]),
          ),
        },
        properties: {},
      })),
    );
  }, [coverage, incident.annotations, overlap, ready]);

  useEffect(() => {
    if (!pick || !ready) return;
    mapRef.current?.easeTo(pick.lng, pick.lat);
  }, [pick, ready]);

  const latitude = props.location?.lat;
  const longitude = props.location?.lng;
  useEffect(() => {
    if (!ready || latitude === undefined || longitude === undefined || prefetched.current) return;
    const connection = getNavigatorConnection();
    if (
      !shouldPrefetchTiles({
        quality,
        effectiveType: connection?.effectiveType,
        saveData: connection?.saveData,
      })
    ) {
      return;
    }
    prefetched.current = true;
    const root = rootRef.current;
    root?.setAttribute('data-tile-prefetch', 'running');
    void prefetchMapTiles({
      urls: incidentTileUrls({ lat: latitude, lng: longitude }, mapConfig, streetTiles.current),
    }).then((result) => {
      root?.setAttribute('data-tile-prefetch', 'done');
      root?.setAttribute('data-tile-bytes', String(result.bytes));
    });
  }, [latitude, longitude, quality, ready]);

  useEffect(() => {
    if (!followHeading || !ready) return;
    const watch = navigator.geolocation.watchPosition((position) => {
      const heading = position.coords.heading;
      if (heading !== null && Number.isFinite(heading)) mapRef.current?.setBearing(heading);
    });
    return () => navigator.geolocation.clearWatch(watch);
  }, [followHeading, ready]);

  function pointFromEvent(event: { clientX: number; clientY: number }) {
    const rect = canvasRef.current?.getBoundingClientRect();
    const map = mapRef.current;
    if (!rect || !map) return null;
    return {
      ...map.unproject(event.clientX - rect.left, event.clientY - rect.top),
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  function openContext(point: { x: number; y: number; lat: number; lng: number }) {
    suppressClick.current = true;
    setSeen(null);
    setContextMenu(point);
  }

  function runContext(action: MapContextAction) {
    if (!contextMenu) return;
    const point = { lat: contextMenu.lat, lng: contextMenu.lng };
    if (action === 'mark') {
      props.onMarkPlace?.({
        ...point,
        label: lookingAtPlace(features, point.lat, point.lng) ?? 'Marked on the map',
      });
    } else if (action === 'here') props.onManualPosition?.(point);
    else if (action === 'look') props.onAskDroneLook?.(point);
    else {
      rememberPin(point);
      props.onSharePoint?.(point);
      setGroundPick({ ...point, droneId: 'shared-point', label: 'Shared point' });
    }
    setContextMenu(null);
  }

  const gate = gatePoint(features, props.location);

  return (
    <div
      ref={rootRef}
      className="map-canvas incident-map"
      onClickCapture={(event) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          return;
        }
        const target = event.target instanceof Element ? event.target : null;
        if (
          target?.closest(
            '.map-tool, .map-layer-menu, .map-context-menu, .maplibregl-ctrl, .drone-map-hit, .detection-map-pin, .map-seen-popup, .map-card, .people-filter-bar',
          )
        ) {
          return;
        }
        if (target?.closest('.annotation-composer, .annotation-card, .map-draw-button')) return;
        const point = pointFromEvent(event);
        if (!point) return;
        setContextMenu(null);
        const map = mapRef.current;
        if (composerOpen && drawTool === 'feature' && !drawn) {
          const siteHit = map?.queryAt(point.x, point.y, SITE_LAYERS)[0];
          const label =
            typeof siteHit?.properties.label === 'string' ? siteHit.properties.label : null;
          const ring = label ? siteFeatureRing(features, label) : null;
          if (label && ring) {
            rootRef.current?.removeAttribute('data-drawing');
            setDrawn({
              kind: 'polygon',
              geometry: { type: 'Polygon', coordinates: [ring] },
              structureRef: label,
            });
          } else {
            setAnnotationError('Tap a building, tank or structure.');
          }
          return;
        }
        // Terra Draw owns clicks while a shape is being drawn.
        if (composerOpen && drawTool && !drawn) return;
        const annotationHit = map?.queryAt(point.x, point.y, ANNOTATION_LAYERS)[0];
        if (annotationHit && typeof annotationHit.properties.annotationId === 'string') {
          setSeen(null);
          setSelectedPersonId(null);
          setSelectedAnnotationId(annotationHit.properties.annotationId);
          return;
        }
        const liveHit = map?.queryAt(point.x, point.y, LIVE_CAMERA_LAYERS)[0];
        if (liveHit && typeof liveHit.properties.shareId === 'string' && props.onOpenLiveView) {
          setSeen(null);
          props.onOpenLiveView(liveHit.properties.shareId);
          return;
        }
        const personHit = map?.queryAt(point.x, point.y, PERSON_LAYERS)[0];
        if (personHit && typeof personHit.properties.participantId === 'string') {
          setSeen(null);
          setSelectedPersonId(personHit.properties.participantId);
          return;
        }
        const clusterHit = map?.queryAt(point.x, point.y, CLUSTER_LAYERS)[0];
        if (clusterHit && map) {
          setSeen(null);
          map.flyTo(point.lng, point.lat, 16);
          return;
        }
        setSeen({
          x: point.x,
          y: point.y,
          label: seenNowLabel(dronesSeeingPoint(incident, point.lat, point.lng, serverNow())),
        });
      }}
      onContextMenuCapture={(event) => {
        event.preventDefault();
        if (composerOpen && drawTool && !drawn) return;
        const point = pointFromEvent(event);
        if (point) openContext(point);
      }}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse') return;
        const start = { x: event.clientX, y: event.clientY };
        const timer = window.setTimeout(() => {
          const point = pointFromEvent({ clientX: start.x, clientY: start.y });
          if (point) openContext(point);
        }, 600);
        press.current = { ...start, timer };
      }}
      onPointerMove={(event) => {
        const current = press.current;
        if (!current) return;
        if (Math.hypot(event.clientX - current.x, event.clientY - current.y) > 12) {
          window.clearTimeout(current.timer);
          press.current = null;
        }
      }}
      onPointerUp={() => {
        if (press.current) window.clearTimeout(press.current.timer);
        press.current = null;
      }}
    >
      <div ref={canvasRef} className="incident-map-canvas" />
      {mapError && (
        <p className="map-site-error" role="alert">
          {mapError}
        </p>
      )}
      {props.onSubmitAnnotation && !composerOpen && (
        <button
          type="button"
          className="map-draw-button button button-primary"
          aria-label="Draw: add to the map"
          onClick={() => {
            setSelectedAnnotationId(null);
            setSelectedPersonId(null);
            setComposerOpen(true);
          }}
        >
          <Icon name="mapPin" size={16} /> Draw
        </button>
      )}
      {props.onSubmitAnnotation && !composerOpen && (
        <button
          type="button"
          className="map-knowledge-button button button-secondary"
          onClick={() => {
            setSelectedAnnotationId(null);
            setSelectedPersonId(null);
            setKnowledgeMode(true);
            setComposerOpen(true);
          }}
        >
          <Icon name="alert" size={16} /> Add site knowledge
        </button>
      )}
      {isCommand && !composerOpen && !knowledgeListOpen && (
        <button
          type="button"
          className="map-knowledge-list-button button button-secondary"
          onClick={() => setKnowledgeListOpen(true)}
        >
          Site warnings
        </button>
      )}
      {knowledgeListOpen && !composerOpen && (
        <KnowledgeList
          features={features}
          participantNames={props.participantNames ?? {}}
          canPromote={viewerRole === 'owner'}
          onPromote={async (feature) => {
            if (!props.onSubmitAnnotation) return;
            await props.onSubmitAnnotation({
              kind: 'polygon',
              category: 'hazard',
              label: `${feature.properties.label} — site hazard`,
              geometry: feature.geometry as AnnotationDraft['geometry'],
              severity: 'critical',
              structureRef: feature.properties.label,
              knowledgeType: 'hazardous_material',
              note: `${feature.properties.label}: hazardous material on the site plan.`,
            });
          }}
          onSelect={(annotationId) => {
            setKnowledgeListOpen(false);
            setSelectedAnnotationId(annotationId);
          }}
          onClose={() => setKnowledgeListOpen(false)}
        />
      )}
      {hotspot && !composerOpen && (
        <HotspotSuggestionCard
          suggestion={{
            key: `${hotspot.droneId}:${hotspot.seq}`,
            droneName: hotspot.droneName,
            lat: hotspot.lat,
            lng: hotspot.lng,
            at: hotspot.at,
          }}
          busy={hotspotBusy}
          onAccept={() => void acceptHotspot()}
          onEdit={() => {
            if (!incidentArea) return;
            setDismissedHotspots(
              (current) => new Set([...current, `${hotspot.droneId}:${hotspot.seq}`]),
            );
            setEditingBase(incidentArea);
            setComposerOpen(true);
            pickTool('polygon');
            mapRef.current?.flyTo(hotspot.lng, hotspot.lat, 17);
          }}
          onDismiss={() =>
            setDismissedHotspots(
              (current) => new Set([...current, `${hotspot.droneId}:${hotspot.seq}`]),
            )
          }
        />
      )}
      {isCommand && props.onSetWind && !composerOpen && <WindControl onSet={props.onSetWind} />}
      {isCommand && coverage.length > 0 && !composerOpen && !boardOpen && (
        <button
          type="button"
          className="map-sectors-button button button-secondary"
          onClick={() => setBoardOpen(true)}
        >
          Sectors
        </button>
      )}
      {boardOpen && !composerOpen && (
        <SectorBoard
          rows={coverage}
          onClose={() => setBoardOpen(false)}
          onSelect={(annotationId) => {
            const sector = incident.annotations[annotationId];
            setBoardOpen(false);
            setSelectedAnnotationId(annotationId);
            if (sector) {
              const point = annotationPoint(sector);
              mapRef.current?.flyTo(point.lng, point.lat, 17);
            }
          }}
        />
      )}
      {composerOpen && (
        <AnnotationComposer
          role={viewerRole}
          base={editingBase}
          staging={{ areaRing, wind, roads }}
          knowledge={knowledgeMode}
          teams={props.teams ?? []}
          drawing={drawTool}
          drawn={drawn}
          error={annotationError}
          busy={annotationBusy}
          onPickTool={pickTool}
          onCancel={closeComposer}
          onSubmit={(draft) => void submitAnnotation(draft)}
        />
      )}
      {selectedAnnotation && !composerOpen && (
        <AnnotationCard
          annotation={selectedAnnotation}
          authorName={props.participantNames?.[selectedAnnotation.createdBy] ?? 'Someone'}
          now={now}
          viewer={props.viewerPosition ?? null}
          canEdit={canChangeSelected}
          versionCount={zoneVersions(incident.annotations, selectedAnnotation.id).length}
          versions={zoneVersions(incident.annotations, selectedAnnotation.id)}
          onEdit={() => {
            setEditingBase(selectedAnnotation);
            setSelectedAnnotationId(null);
            setComposerOpen(true);
            pickTool(TOOL_FOR_KIND[selectedAnnotation.kind]);
          }}
          onShowHistory={() =>
            setPrefs({ ...prefs, layers: { ...prefs.layers, previousBoundaries: true } })
          }
          receipts={
            isCommand && selectedAnnotation.category === 'no_go'
              ? zoneReceiptRows(incident, selectedAnnotation)
              : undefined
          }
          onDiscuss={() =>
            props.onDiscussAnnotation?.({
              ...(selectedAnnotation.callsign ? { callsign: selectedAnnotation.callsign } : {}),
              label: selectedAnnotation.label,
            })
          }
          onAskDrone={() =>
            askDrone({
              kind: 'look_at',
              target: { annotationId: selectedAnnotation.id },
              targetLabel: [selectedAnnotation.callsign, selectedAnnotation.label]
                .filter(Boolean)
                .join(' '),
            })
          }
          onClose={() => setSelectedAnnotationId(null)}
        >
          {isCommand &&
            selectedAnnotation.category === 'search_sector' &&
            selectedAnnotation.status === 'active' && (
              <SectorAssignForm
                key={selectedAnnotation.id}
                sector={selectedAnnotation}
                teams={props.teams ?? []}
                onSave={async ({ team, status }) => {
                  if (!props.onSubmitAnnotation) return;
                  const sector = selectedAnnotation;
                  const result = await props.onSubmitAnnotation({
                    kind: sector.kind,
                    category: sector.category,
                    label: sector.label,
                    geometry: sector.geometry,
                    ...(sector.style ? { style: sector.style } : {}),
                    severity: sector.severity ?? 'info',
                    supersedesId: sector.id,
                    ...(team ? { assignedTeam: team } : {}),
                    sectorStatus: status,
                  });
                  if (result.ok) setSelectedAnnotationId(null);
                }}
              />
            )}
        </AnnotationCard>
      )}
      <PeopleFilterBar
        people={allPeople}
        filter={peopleFilter}
        onChange={setPeopleFilter}
        onFind={(result) => {
          mapRef.current?.flyTo(result.lng, result.lat, result.kind === 'person' ? 18 : 17);
          if (result.participantId) setSelectedPersonId(result.participantId);
        }}
      />
      {selectedPerson && !selectedAnnotation && (
        <PersonCard
          person={selectedPerson}
          viewer={props.viewerPosition ?? null}
          now={now}
          viewerConnected={!offline}
          seenBy={dronesSeeingPoint(incident, selectedPerson.lat, selectedPerson.lng, now).map(
            (drone) => drone.name,
          )}
          trailShown={prefs.layers.personTrails || trailIds.has(selectedPerson.id)}
          onMessage={
            props.onMessagePerson ? () => props.onMessagePerson?.(selectedPerson.id) : undefined
          }
          onAskDroneWatch={
            props.onAskDroneWatch ? () => props.onAskDroneWatch?.(selectedPerson.id) : undefined
          }
          onRequestLiveView={
            props.onRequestLiveView && isCommand
              ? () => props.onRequestLiveView?.(selectedPerson.id)
              : undefined
          }
          onWatchLive={(() => {
            const live = Object.values(incident.liveShares).find(
              (share) =>
                share.participantId === selectedPerson.id &&
                share.status === 'active' &&
                share.source === 'phone',
            );
            return live && props.onOpenLiveView
              ? () => props.onOpenLiveView?.(live.shareId)
              : undefined;
          })()}
          onToggleTrail={() => {
            if (prefs.layers.personTrails) {
              setPrefs({ ...prefs, layers: { ...prefs.layers, personTrails: false } });
              setTrailIds(new Set([selectedPerson.id]));
              return;
            }
            setTrailIds((current) => {
              const next = new Set(current);
              if (next.has(selectedPerson.id)) next.delete(selectedPerson.id);
              else next.add(selectedPerson.id);
              return next;
            });
          }}
          onClose={() => setSelectedPersonId(null)}
        />
      )}
      <MapChrome
        prefs={prefs}
        onChange={setPrefs}
        menuOpen={menuOpen}
        onToggleMenu={() => setMenuOpen((open) => !open)}
        followHeading={followHeading}
        onToggleFollow={() => {
          setFollowHeading((enabled) => {
            if (enabled) mapRef.current?.setBearing(0);
            return !enabled;
          });
        }}
        onRecentre={() => {
          if (!props.location) return;
          setFollowHeading(false);
          mapRef.current?.recentre(props.location.lng, props.location.lat);
        }}
        contextMenu={contextMenu}
        onContextAction={runContext}
        onCloseContext={() => setContextMenu(null)}
        seen={seen}
        onCloseSeen={() => setSeen(null)}
        siteName={siteQuery.data?.properties.name}
        siteError={siteQuery.error instanceof Error ? siteQuery.error.message : undefined}
        selectedPin={activePin}
        onSendPin={() => {
          if (!activePin) return;
          props.onSendToParamedics?.({
            body: activePin.label,
            lat: activePin.lat,
            lng: activePin.lng,
            droneId: activePin.droneId,
          });
        }}
        onDirections={() => {
          if (!activePin || !gate) return;
          setDirections(directionsFromGate(activePin, gate, Object.values(incident.annotations)));
        }}
        directions={directions}
      />
    </div>
  );
}

/** Test hook: injected people (perf spec) carry only names and positions. */
function fromInjected(person: ParticipantMapPosition): MapPerson {
  const at = person.capturedAt ?? Date.now();
  return {
    id: person.id,
    displayName: person.displayName,
    organization: '',
    role: 'field',
    lat: person.lat,
    lng: person.lng,
    source: person.source,
    capturedAt: at,
    receivedAt: person.receivedAt ?? at,
    sourceConnected: person.sourceConnected ?? true,
  };
}
