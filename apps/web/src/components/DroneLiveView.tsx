import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { DroneDetectionState, LatLng } from '@lir/shared';
import type { SiteFeature } from '../api';
import { serverNow, useRealtimeStore } from '../realtime';
import { droneOrdinalName } from './droneMapModel';
import {
  boxPercents,
  clampZoom,
  detectionLabel,
  directionsFromGate,
  footprintForShare,
  gatePoint,
  groundPointFromImage,
  imageNorm,
  lookingAtPlace,
  offeredStreams,
  poseFromDrone,
  snapshotCaption,
  type LiveStreamId,
} from './liveViewModel';
import { LiveViewActions } from './LiveViewActions';
import { leavingNotices } from './leavingNotice';
import { setGroundPick } from './liveViewSelection';
import { useVideoBitmap } from './useVideoBitmap';
import { VideoFrameContainer } from './VideoFrameOverlay';

export interface LiveViewShare {
  droneId: string;
  streamKind: LiveStreamId;
  capturedAt: number;
  jpegBase64: string;
  lat: number;
  lng: number;
  headingDeg?: number;
  caption: string;
  footprint?: LatLng[];
  pose?: ReturnType<typeof poseFromDrone>;
}

export function DroneLiveView({
  droneId,
  phone,
  features,
  gateFallback,
  onRequestStill,
  onMarkPlace,
  onShareView,
  onSendToParamedics,
}: {
  droneId: string;
  phone: boolean;
  features: SiteFeature[];
  gateFallback?: LatLng | null;
  onRequestStill?: () => void;
  onMarkPlace?: (input: { lat: number; lng: number; label: string }) => void;
  onShareView?: (input: LiveViewShare) => void;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
}) {
  const drone = useRealtimeStore((state) => state.incidentState.drones[droneId]);
  const annotations = useRealtimeStore((state) => state.incidentState.annotations);
  const incident = useRealtimeStore((state) => state.incidentState);
  const paused = useRealtimeStore((state) => state.pausedVideoByDrone[droneId]);
  const frames = useRealtimeStore((state) => state.videoFramesByStream);
  const fallback = useRealtimeStore((state) => state.videoFramesByDrone[droneId]);
  const streams = offeredStreams(drone?.capabilities ?? []);
  const [stream, setStream] = useState<LiveStreamId>(
    drone?.camera?.streamKind === 'rgb' ? 'rgb' : 'thermal',
  );
  const activeStream = streams.includes(stream) ? stream : (streams[0] ?? stream);
  const frame =
    frames[`${droneId}:${activeStream}`] ??
    (fallback?.streamId === activeStream || !fallback?.streamId ? fallback : undefined);
  const { canvasRef, imageSrc } = useVideoBitmap(frame?.data);
  const [fullscreen, setFullscreen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pick, setPick] = useState<LatLng | null>(null);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);
  const [directions, setDirections] = useState<string | null>(null);
  const pinch = useRef<{ distance: number; zoom: number } | null>(null);
  const pinched = useRef(false);
  const attachedIds = Object.values(incident.drones)
    .filter((item) => item.attached)
    .map((item) => item.id);
  const ordinal = drone
    ? attachedIds.includes(drone.id)
      ? droneOrdinalName(drone.id, attachedIds)
      : drone.name
    : 'Drone';
  const detections = (drone?.warnings ?? []).filter(
    (warning) => warning.name === 'detection' && warning.detection?.streamId === activeStream,
  );
  const selected = detections.find((warning) => warning.seq === selectedSeq)?.detection;
  const selectedText = selected ? labelFor(selected, features) : null;
  const left = drone
    ? leavingNotices({ state: incident, viewedDroneId: droneId, now: serverNow() }).find(
        (notice) => notice.droneId === droneId && notice.kind === 'left',
      )
    : undefined;
  const gate = gatePoint(features, gateFallback);
  const sample = frame
    ? {
        capturedAt: frame.capturedAt,
        receivedAt: frame.receivedAt,
        sourceConnected: drone?.status !== 'disconnected',
      }
    : null;

  function placeTap(event: ReactPointerEvent<HTMLDivElement>) {
    if (pinched.current) {
      pinched.current = false;
      return;
    }
    if (phone && !fullscreen) {
      setFullscreen(true);
      return;
    }
    if (!drone) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const width = rect.width || 1;
    const height = rect.height || 1;
    const local = imageNorm(
      (event.clientX - rect.left) / width,
      (event.clientY - rect.top) / height,
      zoom,
    );
    const point = groundPointFromImage(drone, local.x, local.y);
    if (!point) return;
    setPick(point);
    setGroundPick({
      ...point,
      droneId,
      label: lookingAtPlace(features, point.lat, point.lng) ?? 'Marked from the live view',
    });
  }

  function share() {
    if (!drone || !pick || !frame?.data || !onShareView) return;
    const pose = poseFromDrone(drone);
    const place = lookingAtPlace(features, pick.lat, pick.lng);
    const raw = frame.data.includes(',') ? (frame.data.split(',')[1] ?? '') : frame.data;
    onShareView({
      droneId,
      streamKind: activeStream,
      capturedAt: frame.capturedAt,
      jpegBase64: raw,
      lat: pick.lat,
      lng: pick.lng,
      ...(pose ? { headingDeg: pose.headingDeg, pose } : {}),
      caption: snapshotCaption({
        droneName: ordinal,
        streamKind: activeStream,
        capturedAt: frame.capturedAt,
        ...(place ? { place } : {}),
      }),
      footprint: footprintForShare(drone),
    });
  }

  return (
    <div
      className={`drone-live-view ${fullscreen ? 'drone-live-fullscreen' : ''}`}
      data-video-drone-id={droneId}
      data-live-stream={activeStream}
    >
      {streams.length > 1 && (
        <div className="live-stream-switch" role="group" aria-label="Camera stream">
          {streams.map((item) => (
            <button
              key={item}
              type="button"
              className={item === activeStream ? 'active' : ''}
              aria-pressed={item === activeStream}
              onClick={() => setStream(item)}
            >
              {item === 'rgb' ? 'RGB' : 'Thermal'}
            </button>
          ))}
        </div>
      )}
      <VideoFrameContainer
        sample={sample}
        pausedForBandwidth={Boolean(paused)}
        pausedMessage={paused?.message}
        onRequestStill={onRequestStill}
      >
        <div
          className="live-view-stage"
          style={{ transform: `scale(${zoom})` }}
          onPointerUp={placeTap}
          onTouchStart={(event) => {
            if (event.touches.length < 2) return;
            const [first, second] = [event.touches[0]!, event.touches[1]!];
            pinch.current = {
              distance: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
              zoom,
            };
          }}
          onTouchMove={(event) => {
            if (!pinch.current || event.touches.length < 2) return;
            pinched.current = true;
            const [first, second] = [event.touches[0]!, event.touches[1]!];
            const distance = Math.hypot(
              first.clientX - second.clientX,
              first.clientY - second.clientY,
            );
            setZoom(clampZoom(pinch.current.zoom * (distance / pinch.current.distance)));
          }}
          onTouchEnd={() => {
            pinch.current = null;
          }}
        >
          <canvas
            ref={canvasRef}
            className="drone-video-frame-img"
            aria-label={`${ordinal} live view`}
          />
          {imageSrc && <img src={imageSrc} alt="" className="drone-video-frame-img" />}
          {detections.map((warning) =>
            warning.detection?.bbox ? (
              <button
                key={warning.seq}
                type="button"
                className="live-detection-box"
                style={boxPercents(warning.detection.bbox)}
                aria-label={labelFor(warning.detection, features)}
                onPointerUp={(event) => {
                  event.stopPropagation();
                  setSelectedSeq(warning.seq);
                  setDirections(null);
                  setGroundPick({
                    lat: warning.detection!.lat,
                    lng: warning.detection!.lng,
                    droneId,
                    label: labelFor(warning.detection!, features),
                  });
                }}
              />
            ) : null,
          )}
        </div>
      </VideoFrameContainer>
      <LiveViewActions
        left={left}
        pick={pick}
        features={features}
        selected={selected}
        selectedText={selectedText}
        directions={directions}
        droneId={droneId}
        fullscreen={fullscreen}
        onMarkPlace={onMarkPlace}
        onShare={share}
        onSendToParamedics={onSendToParamedics}
        onDirections={() => {
          if (!selected || !gate) return;
          setDirections(directionsFromGate(selected, gate, Object.values(annotations)));
        }}
        onClose={() => {
          setFullscreen(false);
          setZoom(1);
        }}
      />
    </div>
  );
}

function labelFor(detection: DroneDetectionState, features: readonly SiteFeature[]): string {
  const place = lookingAtPlace(features, detection.lat, detection.lng);
  return detectionLabel({ ...detection, ...(place ? { place } : {}) });
}
