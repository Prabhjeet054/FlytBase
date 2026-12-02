import { useEffect, useRef, useState } from 'react';
import { dronesSeeingPoint, type LatLng } from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import 'maplibre-gl/dist/maplibre-gl.css';
import { getSite } from '../api';
import type { ParticipantMapPosition } from '../components/MapCanvas';
import type { DroneMapPosition } from '../components/droneMapModel';
import { directionsFromGate, gatePoint, lookingAtPlace } from '../components/liveViewModel';
import { seenNowLabel } from '../components/droneMapModel';
import { setGroundPick, useGroundPick } from '../components/liveViewSelection';
import { useFreshness, useViewerOffline } from '../hooks/useFreshness';
import { getNavigatorConnection } from '../realtime/quality';
import { serverNow, useRealtimeStore } from '../realtime';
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

export interface IncidentMapProps {
  siteId?: string;
  incidentId?: string;
  sessionToken?: string | null;
  location?: LatLng;
  onMapVisible?: () => void;
  participantPositions?: ParticipantMapPosition[];
  dronePositions?: DroneMapPosition[];
  onSelectDrone?: (droneId: string) => void;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
  onMarkPlace?: (input: { lat: number; lng: number; label: string }) => void;
  onManualPosition?: (position: LatLng) => void;
  onSharePoint?: (position: LatLng) => void;
  onAskDroneLook?: (position: LatLng) => void;
}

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
  const quality = useRealtimeStore((state) => state.quality);
  const offline = useViewerOffline();
  useFreshness('participantPosition', { exists: false });
  const pick = useGroundPick();
  const injectedPeople = useInjectedParticipants();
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
      mapRef.current?.destroy();
      mapRef.current = null;
    };
    // The map is created once. Base-style changes go through setBase.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      people: injectedPeople ?? props.participantPositions ?? [],
      drones: props.dronePositions ?? [],
      location: props.location,
      now: serverNow(),
      viewerConnected: !offline,
      showDrones: prefs.layers.drones,
      showPins: prefs.layers.pins,
      pins,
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
    injectedPeople,
    offline,
    pick,
    pins,
    prefs.layers.drones,
    prefs.layers.pins,
    props,
    ready,
  ]);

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
            '.map-tool, .map-layer-menu, .map-context-menu, .maplibregl-ctrl, .drone-map-hit, .detection-map-pin, .map-seen-popup',
          )
        ) {
          return;
        }
        const point = pointFromEvent(event);
        if (!point) return;
        setContextMenu(null);
        setSeen({
          x: point.x,
          y: point.y,
          label: seenNowLabel(dronesSeeingPoint(incident, point.lat, point.lng, serverNow())),
        });
      }}
      onContextMenuCapture={(event) => {
        event.preventDefault();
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
