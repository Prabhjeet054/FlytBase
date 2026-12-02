import { useState } from 'react';
import type { Alert, DroneState, DroneTelemetryField } from '@lir/shared';
import { haversineMeters } from '@lir/shared';
import type { SiteFeature } from '../api';
import { useFreshness } from '../hooks/useFreshness';
import { serverNow, useRealtimeStore } from '../realtime';
import { FreshnessBadge } from './FreshnessBadge';
import {
  describeActivity,
  describeCamera,
  dronePhase,
  linkFlags,
  linkLostAgeSec,
  formatTelemetryValue,
  nearestSiteFeature,
  numericField,
  phaseLabel,
  prettifyFieldKey,
  statusChip,
  textField,
} from './dronePresentation';
import { MAX_PINNED_FIELDS, togglePinnedField } from './pinnedFields';
import { VideoFrameContainer } from './VideoFrameOverlay';

export function DroneDetail({
  drone,
  telemetry,
  attached,
  sourceConnected,
  features,
  viewer,
  pinned,
  onPinChange,
  onBack,
  onRequestStill,
  phone,
}: {
  drone: { id: string; name: string; model: string; status: string };
  telemetry: Record<string, DroneTelemetryField>;
  attached: boolean;
  sourceConnected: boolean;
  features: SiteFeature[];
  viewer: { lat: number; lng: number } | null;
  pinned: string[];
  onPinChange: (keys: string[]) => void;
  onBack: () => void;
  onRequestStill?: () => void;
  phone: boolean;
}) {
  const realtime = useRealtimeStore((state) => state.incidentState.drones[drone.id]);
  const alerts = useRealtimeStore((state) => state.incidentState.alerts.active);
  const videoFrame = useRealtimeStore((state) => state.videoFramesByDrone[drone.id]);
  const pausedState = useRealtimeStore((state) => state.pausedVideoByDrone[drone.id]);
  const [tableOpen, setTableOpen] = useState(!phone);
  const position = realtime?.position;
  const feature = position ? nearestSiteFeature(features, position.lat, position.lng) : null;
  const flightMode = textField(telemetry, ['flight_mode', 'flightMode']);
  const phase = dronePhase({
    status: realtime?.status ?? drone.status,
    flightMode,
    ...linkFlags(realtime),
  });
  const chip = statusChip({
    phase,
    ageSec: phase === 'link_lost' ? linkLostAgeSec(realtime, serverNow()) : undefined,
    etaSec: numericField(telemetry, ['rth_eta_sec', 'rthEtaSec', 'eta_sec']),
  });
  const altitude = numericField(telemetry, ['altitude_m', 'altitudeM', 'alt_m', 'altM']);
  const heading = position?.headingDeg ?? numericField(telemetry, ['heading_deg', 'headingDeg']);
  const gimbal = numericField(telemetry, ['gimbal_pitch_deg', 'gimbalPitchDeg', 'gimbal_pitch']);
  const distance = position && viewer ? haversineMeters(position, viewer) : null;
  const positionFreshness = useFreshness('dronePosition', {
    capturedAt: position?.capturedAt,
    receivedAt: position?.receivedAt,
    sourceConnected,
    exists: Boolean(position),
    removed: !attached,
  });
  const videoSample = videoFrame
    ? {
        capturedAt: videoFrame.capturedAt,
        receivedAt: videoFrame.receivedAt,
        sourceConnected: sourceConnected && realtime?.streamState !== 'disconnected',
        exists: true,
        removed: !attached,
      }
    : { exists: false, removed: !attached };

  const warnings = droneWarnings(realtime, alerts, drone.id);

  return (
    <article className={`drone-detail ${phone ? 'drone-detail-phone' : ''}`} data-drone-detail={drone.id}>
      <button type="button" className="drone-back" data-drone-back onClick={onBack}>
        Back to drones
      </button>
      <header className="drone-detail-heading">
        <div>
          <h2>{drone.name}</h2>
          <p>
            {drone.model} · {phaseLabel(phase)}
          </p>
          <p className="drone-activity-line">{describeActivity(phase, flightMode, feature)}</p>
        </div>
        <div className="drone-detail-status">
          {chip && <span className={`drone-status-chip drone-status-${phase}`}>{chip}</span>}
          <span data-drone-freshness={positionFreshness.state}>
            <FreshnessBadge
              state={positionFreshness.state}
              ageMs={positionFreshness.ageMs}
              reason={positionFreshness.reason}
              title={positionFreshness.label}
            />
            <OldReading stale={positionFreshness.state === 'disconnected'} />
          </span>
        </div>
      </header>
      <div className="drone-live-view" data-video-drone-id={drone.id}>
        <VideoFrameContainer
          sample={videoSample}
          pausedForBandwidth={Boolean(pausedState)}
          pausedMessage={pausedState?.message}
          onRequestStill={onRequestStill}
        >
          {videoFrame?.data ? (
            <img src={videoFrame.data} alt={`${drone.name} live view`} className="drone-video-frame-img" />
          ) : (
            <div className="drone-video-placeholder">{drone.name} live view</div>
          )}
        </VideoFrameContainer>
      </div>
      <section className="drone-detail-section" aria-label="Position">
        <h3>Position</h3>
        <div className="drone-metric-row" data-metric="position">
          <span className="drone-metric-name">Lat, lng</span>
          <span className="drone-metric-value">
            {position ? `${position.lat.toFixed(5)}, ${position.lng.toFixed(5)}` : '—'}
          </span>
          <FreshnessBadge
            state={positionFreshness.state}
            ageMs={positionFreshness.ageMs}
            reason={positionFreshness.reason}
            title={positionFreshness.label}
          />
          <OldReading stale={positionFreshness.state === 'disconnected'} />
        </div>
        <div className="drone-metric-row">
          <span className="drone-metric-name">Altitude</span>
          <span className="drone-metric-value">{altitude === null ? '—' : `${formatTelemetryValue(altitude, 'm')}`}</span>
        </div>
        <div className="drone-metric-row">
          <span className="drone-metric-name">Heading</span>
          <span className="drone-metric-value">{heading === null ? '—' : `${Math.round(heading)}°`}</span>
        </div>
        <div className="drone-metric-row">
          <span className="drone-metric-name">Nearest</span>
          <span className="drone-metric-value">{feature ?? '—'}</span>
        </div>
        <div className="drone-metric-row">
          <span className="drone-metric-name">Distance to me</span>
          <span className="drone-metric-value">{distance === null ? '—' : `${Math.round(distance)} m`}</span>
        </div>
      </section>
      <section className="drone-detail-section" aria-label="Camera">
        <h3>Camera</h3>
        <p>{describeCamera({ headingDeg: heading, gimbalPitchDeg: gimbal, feature })}</p>
      </section>
      <section className="drone-detail-section" aria-label="Warnings">
        <h3>Warnings</h3>
        {warnings.length === 0 ? (
          <p className="panel-empty-state">No active warnings.</p>
        ) : (
          <ul className="drone-warning-list">
            {warnings.map((warning) => (
              <li key={warning.id}>{warning.text}</li>
            ))}
          </ul>
        )}
      </section>
      <section className="drone-detail-section" aria-label="Telemetry">
        {phone ? (
          <button type="button" className="drone-table-toggle" aria-expanded={tableOpen} onClick={() => setTableOpen((open) => !open)}>
            Telemetry {tableOpen ? 'Hide' : 'Show'}
          </button>
        ) : (
          <h3>Telemetry</h3>
        )}
        {(!phone || tableOpen) && (
          <div className="drone-metrics">
            {Object.entries(telemetry).length === 0 ? (
              <p className="panel-empty-state">No telemetry yet.</p>
            ) : (
              Object.entries(telemetry).map(([fieldKey, field]) => (
                <TelemetryFieldRow
                  key={fieldKey}
                  fieldKey={fieldKey}
                  field={field}
                  attached={attached}
                  sourceConnected={sourceConnected}
                  pinned={pinned.includes(fieldKey)}
                  pinDisabled={!pinned.includes(fieldKey) && pinned.length >= MAX_PINNED_FIELDS}
                  onTogglePin={() => onPinChange(togglePinnedField(drone.id, fieldKey))}
                />
              ))
            )}
          </div>
        )}
      </section>
    </article>
  );
}

function TelemetryFieldRow({
  fieldKey,
  field,
  attached,
  sourceConnected,
  pinned,
  pinDisabled,
  onTogglePin,
}: {
  fieldKey: string;
  field: DroneTelemetryField;
  attached: boolean;
  sourceConnected: boolean;
  pinned: boolean;
  pinDisabled: boolean;
  onTogglePin: () => void;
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
      <span className="drone-metric-name">{field.label ?? prettifyFieldKey(fieldKey)}</span>
      <span className="drone-metric-value">
        {formatTelemetryValue(field.value, field.unit)}
        <OldReading stale={freshness.state === 'disconnected'} />
      </span>
      <FreshnessBadge state={freshness.state} ageMs={freshness.ageMs} reason={freshness.reason} title={freshness.label} />
      <button type="button" className="drone-pin" aria-pressed={pinned} disabled={pinDisabled} onClick={onTogglePin}>
        {pinned ? 'Unpin' : 'Pin'}
      </button>
    </div>
  );
}

export function OldReading({ stale }: { stale: boolean }) {
  if (!stale) return null;
  return <span className="drone-value-old">old</span>;
}

function droneWarnings(
  realtime: DroneState | undefined,
  alerts: Record<string, Alert>,
  droneId: string,
): Array<{ id: string; text: string }> {
  const fromAlerts = Object.values(alerts)
    .filter((alert) => alert.subject.droneId === droneId && alert.resolvedAt === undefined)
    .map((alert) => ({ id: alert.id, text: alert.message }));
  const fromDrone = (realtime?.warnings ?? []).map((warning) => ({
    id: `${warning.name}:${warning.seq}`,
    text: warning.detail ? `${warning.name}: ${warning.detail}` : warning.name,
  }));
  return [...fromAlerts, ...fromDrone];
}
