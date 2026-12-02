import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DroneState, DroneTelemetryField } from '@lir/shared';
import {
  attachIncidentDrone,
  detachIncidentDrone,
  getAvailableIncidentDrones,
  type IncidentDrone,
} from '../api';
import { useFreshness } from '../hooks/useFreshness';
import { useRealtimeStore } from '../realtime';
import { FreshnessBadge } from './FreshnessBadge';
import { Icon } from './Icon';
import { VideoFrameContainer } from './VideoFrameOverlay';

interface MergedDroneView {
  id: string;
  name: string;
  model: string;
  status: string;
  attached: boolean;
  lastTelemetryAt: number | null;
  realtime?: DroneState;
}

function formatTelemetryValue(field: DroneTelemetryField): string {
  const valueText =
    typeof field.value === 'boolean' ? (field.value ? 'Yes' : 'No') : String(field.value ?? '—');
  return field.unit ? `${valueText} ${field.unit}` : valueText;
}

function TelemetryFieldRow({
  fieldKey,
  field,
  attached,
  sourceConnected,
}: {
  fieldKey: string;
  field: DroneTelemetryField;
  attached: boolean;
  sourceConnected: boolean;
}) {
  const freshness = useFreshness('droneTelemetry', {
    capturedAt: field.capturedAt,
    receivedAt: field.receivedAt,
    sourceConnected,
    exists: true,
    removed: !attached,
  });

  return (
    <div
      className={`drone-metric-row ${field.severity ? `drone-metric-severity-${field.severity}` : ''}`.trim()}
      data-telemetry-field={fieldKey}
    >
      <span className="drone-metric-name">{field.label ?? fieldKey}</span>
      <span className="drone-metric-value">{formatTelemetryValue(field)}</span>
      <FreshnessBadge
        state={freshness.state}
        ageMs={freshness.ageMs}
        reason={freshness.reason}
        title={freshness.label}
      />
    </div>
  );
}

function DroneCard({
  drone,
  onRequestStill,
  onDetach,
  busy = false,
}: {
  drone: MergedDroneView;
  onRequestStill?: (droneId: string) => void;
  onDetach?: (droneId: string) => void;
  busy?: boolean;
}) {
  const rt = drone.realtime;
  const attached = rt ? rt.attached : drone.attached;
  const effectiveStatus = rt?.status ?? drone.status;
  const sourceConnected =
    attached && effectiveStatus !== 'disconnected' && effectiveStatus !== 'offline';
  const pausedState = useRealtimeStore((state) => state.pausedVideoByDrone[drone.id]);
  const videoFrame = useRealtimeStore((state) => state.videoFramesByDrone[drone.id]);
  // Re-evaluates every 1s via useFreshness hooks below so stale frame timestamps age out
  const frameWindowCutoff = Date.now() - 3_000;
  const recentWindowCount = videoFrame
    ? videoFrame.recentArrivalTimes.filter((ts) => ts >= frameWindowCutoff).length
    : 0;
  const recentWindowFps = Math.round((recentWindowCount / 3) * 100) / 100;

  const positionFreshness = useFreshness(
    'dronePosition',
    rt?.position
      ? {
          capturedAt: rt.position.capturedAt,
          receivedAt: rt.position.receivedAt,
          sourceConnected,
          exists: true,
          removed: !attached,
        }
      : {
          exists: false,
          removed: !attached,
        },
  );

  const videoSample = videoFrame
    ? {
        capturedAt: videoFrame.capturedAt,
        receivedAt: videoFrame.receivedAt,
        sourceConnected: sourceConnected && rt?.streamState !== 'disconnected',
        exists: true,
        removed: !attached,
      }
    : rt && rt.streamState !== 'unavailable' && rt.streamStateUpdatedAt !== undefined
      ? {
          capturedAt: rt.streamStateUpdatedAt,
          receivedAt: rt.streamStateUpdatedAt,
          sourceConnected: sourceConnected && rt.streamState !== 'disconnected',
          exists: true,
          removed: !attached,
        }
      : {
          exists: false,
          removed: !attached,
        };
  const videoFreshness = useFreshness('droneVideo', videoSample);

  const summarySample = rt?.position
    ? {
        capturedAt: rt.position.capturedAt,
        receivedAt: rt.position.receivedAt,
        sourceConnected,
        exists: true,
        removed: !attached,
      }
    : drone.lastTelemetryAt && drone.lastTelemetryAt > 0
      ? {
          capturedAt: drone.lastTelemetryAt,
          receivedAt: drone.lastTelemetryAt,
          sourceConnected,
          exists: true,
          removed: !attached,
        }
      : { exists: false, removed: !attached };
  const summaryFreshness = useFreshness('dronePosition', summarySample);

  const telemetryEntries = rt ? Object.entries(rt.telemetry) : [];

  return (
    <div className="drone-card" data-drone-id={drone.id}>
      <div className="drone-row">
        <span className="drone-icon-box">
          <Icon name="drone" size={18} />
        </span>
        <span className="drone-copy">
          <strong>{drone.name}</strong>
          <small>
            {drone.model} · {effectiveStatus}
          </small>
        </span>
        <FreshnessBadge
          state={summaryFreshness.state}
          ageMs={summaryFreshness.ageMs}
          reason={summaryFreshness.reason}
          compact
          title={summaryFreshness.label}
        />
        {onDetach && (
          <button
            type="button"
            className="text-button drone-detach-button"
            disabled={busy}
            onClick={() => onDetach(drone.id)}
          >
            Detach
          </button>
        )}
      </div>

      {(rt?.position || telemetryEntries.length > 0 || videoFreshness.state !== 'unavailable') && (
        <div className="drone-metrics">
          {rt?.position && (
            <div className="drone-metric-row" data-metric="position">
              <span className="drone-metric-name">Position</span>
              <span className="drone-metric-value">
                {rt.position.lat.toFixed(4)}, {rt.position.lng.toFixed(4)}
              </span>
              <FreshnessBadge
                state={positionFreshness.state}
                ageMs={positionFreshness.ageMs}
                reason={positionFreshness.reason}
                title={positionFreshness.label}
              />
            </div>
          )}

          {videoFreshness.state !== 'unavailable' && (
            <div className="drone-metric-row" data-metric="video">
              <span className="drone-metric-name">Video</span>
              <span className="drone-metric-value">{rt?.streamState ?? 'unknown'}</span>
              <FreshnessBadge
                state={videoFreshness.state}
                ageMs={videoFreshness.ageMs}
                reason={videoFreshness.reason}
                title={videoFreshness.label}
              />
            </div>
          )}

          {telemetryEntries.map(([fieldKey, field]) => (
            <TelemetryFieldRow
              key={fieldKey}
              fieldKey={fieldKey}
              field={field}
              attached={attached}
              sourceConnected={sourceConnected}
            />
          ))}
        </div>
      )}

      {(videoFrame || pausedState) && (
        <div
          className="drone-video-preview"
          data-video-drone-id={drone.id}
          data-video-fps={String(pausedState ? 0 : recentWindowFps)}
          data-video-frames={String(videoFrame?.frameCount ?? 0)}
          data-video-mode={pausedState ? 'paused' : (videoFrame?.variant ?? 'full')}
        >
          <VideoFrameContainer
            sample={videoSample}
            pausedForBandwidth={Boolean(pausedState)}
            pausedMessage={pausedState?.message}
            onRequestStill={onRequestStill ? () => onRequestStill(drone.id) : undefined}
          >
            {videoFrame?.data ? (
              <img
                src={videoFrame.data}
                alt={`${drone.name} live feed`}
                className="drone-video-frame-img"
              />
            ) : (
              <div className="drone-video-placeholder">{drone.name} feed</div>
            )}
          </VideoFrameContainer>
          <div className="drone-video-meta">
            <span>
              {pausedState
                ? 'Paused'
                : `${recentWindowFps.toFixed(2)} fps · ${videoFrame?.variant ?? 'full'}`}
            </span>
            <span>{videoFrame?.frameCount ?? 0} frames</span>
          </div>
        </div>
      )}
    </div>
  );
}

export function DronesPanel({
  drones,
  incidentId,
  sessionToken,
  canManageDrones = false,
  onRequestStill,
}: {
  drones: IncidentDrone[];
  incidentId?: string;
  sessionToken?: string | null;
  canManageDrones?: boolean;
  onRequestStill?: (droneId: string) => void;
}) {
  const [manageOpen, setManageOpen] = useState(false);
  const [busyDroneId, setBusyDroneId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const realtimeDrones = useRealtimeStore((state) => state.incidentState.drones);
  const merged = new Map<string, MergedDroneView>();

  const availableQuery = useQuery({
    queryKey: ['incident-drones-available', incidentId],
    queryFn: () => getAvailableIncidentDrones(incidentId!, sessionToken!),
    enabled: Boolean(canManageDrones && manageOpen && incidentId && sessionToken),
    refetchInterval: manageOpen ? 2_000 : false,
    retry: false,
  });

  for (const drone of drones) {
    const rt = realtimeDrones[drone.id];
    if (rt && !rt.attached) continue;
    merged.set(drone.id, {
      id: drone.id,
      name: rt?.name ?? drone.name,
      model: rt?.model ?? drone.model,
      status: rt?.status ?? drone.status,
      attached: true,
      lastTelemetryAt: drone.lastTelemetryAt,
      realtime: rt,
    });
  }

  for (const rtDrone of Object.values(realtimeDrones)) {
    if (!rtDrone.attached || merged.has(rtDrone.id)) continue;
    merged.set(rtDrone.id, {
      id: rtDrone.id,
      name: rtDrone.name,
      model: rtDrone.model,
      status: rtDrone.status,
      attached: rtDrone.attached,
      lastTelemetryAt: rtDrone.lastTelemetryAt,
      realtime: rtDrone,
    });
  }

  const droneList = Array.from(merged.values());

  async function handleAttach(droneId: string) {
    if (!incidentId || !sessionToken) return;
    setBusyDroneId(droneId);
    try {
      await attachIncidentDrone(incidentId, droneId, sessionToken);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['incident-drones', incidentId] }),
        queryClient.invalidateQueries({ queryKey: ['incident-drones-available', incidentId] }),
      ]);
    } finally {
      setBusyDroneId(null);
    }
  }

  async function handleDetach(droneId: string) {
    if (!incidentId || !sessionToken) return;
    setBusyDroneId(droneId);
    try {
      await detachIncidentDrone(incidentId, droneId, sessionToken);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['incident-drones', incidentId] }),
        queryClient.invalidateQueries({ queryKey: ['incident-drones-available', incidentId] }),
      ]);
    } finally {
      setBusyDroneId(null);
    }
  }

  const unattachedAvailable = (availableQuery.data?.drones ?? []).filter(
    (candidate) => !candidate.attached && !merged.has(candidate.id),
  );

  return (
    <section className="panel-section drones-panel">
      <div className="panel-section-heading">
        <div>
          <h2>Aircraft</h2>
          <span className="panel-subtitle">{droneList.length} attached to this incident</span>
        </div>
        <div className="drone-heading-actions">
          {canManageDrones && incidentId && sessionToken && (
            <button
              type="button"
              className="text-button"
              aria-expanded={manageOpen}
              onClick={() => setManageOpen((open) => !open)}
            >
              {manageOpen ? 'Done' : 'Attach drones'}
            </button>
          )}
          <span className="aircraft-count">
            <Icon name="drone" size={14} /> {String(droneList.length).padStart(2, '0')}
          </span>
        </div>
      </div>

      {canManageDrones && manageOpen && (
        <div className="drone-inventory" aria-label="Available simulator drones">
          {availableQuery.isPending ? (
            <p className="panel-empty-state">Checking simulator inventory…</p>
          ) : unattachedAvailable.length === 0 ? (
            <p className="panel-empty-state">No unattached simulator drones available.</p>
          ) : (
            unattachedAvailable.map((candidate) => (
              <div
                className="drone-inventory-row"
                key={candidate.id}
                data-available-drone-id={candidate.id}
              >
                <span>
                  <strong>{candidate.name}</strong>
                  <small>
                    {candidate.model} · {candidate.sourceConnected ? 'online' : candidate.status}
                  </small>
                </span>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={busyDroneId === candidate.id}
                  onClick={() => void handleAttach(candidate.id)}
                >
                  {busyDroneId === candidate.id ? 'Attaching…' : 'Attach'}
                </button>
              </div>
            ))
          )}
        </div>
      )}

      <div className="drone-list">
        {droneList.length === 0 ? (
          <p className="panel-empty-state">No drones attached to this incident.</p>
        ) : (
          droneList.map((drone) => (
            <DroneCard
              key={drone.id}
              drone={drone}
              onRequestStill={onRequestStill}
              onDetach={
                canManageDrones && incidentId && sessionToken
                  ? (droneId) => void handleDetach(droneId)
                  : undefined
              }
              busy={busyDroneId === drone.id}
            />
          ))
        )}
      </div>
    </section>
  );
}
