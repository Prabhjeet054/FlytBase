import type { DroneState, DroneTelemetryField } from '@lir/shared';
import type { IncidentDrone } from '../api';
import { useFreshness } from '../hooks/useFreshness';
import { useRealtimeStore } from '../realtime';
import { FreshnessBadge } from './FreshnessBadge';
import { Icon } from './Icon';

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
}: {
  fieldKey: string;
  field: DroneTelemetryField;
  attached: boolean;
}) {
  const freshness = useFreshness('droneTelemetry', {
    capturedAt: field.capturedAt,
    receivedAt: field.receivedAt,
    sourceConnected: attached,
    exists: true,
    removed: !attached,
  });

  return (
    <div className="drone-metric-row" data-telemetry-field={fieldKey}>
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

function DroneCard({ drone }: { drone: MergedDroneView }) {
  const rt = drone.realtime;
  const attached = rt ? rt.attached : drone.attached;

  const positionFreshness = useFreshness(
    'dronePosition',
    rt?.position
      ? {
          capturedAt: rt.position.capturedAt,
          receivedAt: rt.position.receivedAt,
          sourceConnected: attached,
          exists: true,
          removed: !attached,
        }
      : {
          exists: false,
          removed: !attached,
        },
  );

  const videoSample =
    rt && rt.streamState !== 'unavailable' && rt.streamStateUpdatedAt !== undefined
      ? {
          capturedAt: rt.streamStateUpdatedAt,
          receivedAt: rt.streamStateUpdatedAt,
          sourceConnected: attached && rt.streamState !== 'disconnected',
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
        sourceConnected: attached,
        exists: true,
        removed: !attached,
      }
    : drone.lastTelemetryAt && drone.lastTelemetryAt > 0
      ? {
          capturedAt: drone.lastTelemetryAt,
          receivedAt: drone.lastTelemetryAt,
          sourceConnected: attached,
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
            {drone.model} · {drone.status}
          </small>
        </span>
        <FreshnessBadge
          state={summaryFreshness.state}
          ageMs={summaryFreshness.ageMs}
          reason={summaryFreshness.reason}
          compact
          title={summaryFreshness.label}
        />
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
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function DronesPanel({ drones }: { drones: IncidentDrone[] }) {
  const realtimeDrones = useRealtimeStore((state) => state.incidentState.drones);
  const merged = new Map<string, MergedDroneView>();

  for (const drone of drones) {
    merged.set(drone.id, {
      id: drone.id,
      name: drone.name,
      model: drone.model,
      status: drone.status,
      attached: true,
      lastTelemetryAt: drone.lastTelemetryAt,
      realtime: realtimeDrones[drone.id],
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

  return (
    <section className="panel-section drones-panel">
      <div className="panel-section-heading">
        <div>
          <h2>Aircraft</h2>
          <span className="panel-subtitle">{droneList.length} attached to this incident</span>
        </div>
        <span className="aircraft-count">
          <Icon name="drone" size={14} /> {String(droneList.length).padStart(2, '0')}
        </span>
      </div>
      <div className="drone-list">
        {droneList.length === 0 ? (
          <p className="panel-empty-state">No drones attached to this incident.</p>
        ) : (
          droneList.map((drone) => <DroneCard key={drone.id} drone={drone} />)
        )}
      </div>
    </section>
  );
}
