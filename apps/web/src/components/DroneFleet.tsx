import { useQuery } from '@tanstack/react-query';
import type { DroneState } from '@lir/shared';
import { getAvailableIncidentDrones, type IncidentDrone, type SiteFeature } from '../api';
import { useFreshness } from '../hooks/useFreshness';
import { serverNow, useRealtimeStore } from '../realtime';
import { OldReading } from './DroneDetail';
import { FreshnessBadge } from './FreshnessBadge';
import { Icon } from './Icon';
import {
  batterySummary,
  describeActivity,
  dronePhase,
  formatTelemetryValue,
  linkFlags,
  linkLostAgeSec,
  nearestSiteFeature,
  numericField,
  phaseLabel,
  prettifyFieldKey,
  statusChip,
  textField,
} from './dronePresentation';

export interface MergedDroneView {
  id: string;
  name: string;
  model: string;
  status: string;
  attached: boolean;
  lastTelemetryAt: number | null;
  realtime?: DroneState;
}

export function DroneListRow({
  drone,
  features,
  pins,
  onOpen,
}: {
  drone: MergedDroneView;
  features: SiteFeature[];
  pins: string[];
  onOpen: () => void;
}) {
  const rt = drone.realtime;
  const telemetry = rt?.telemetry ?? {};
  const connected = sourceConnected(drone);
  const flightMode = textField(telemetry, ['flight_mode', 'flightMode']);
  const phase = dronePhase({ status: rt?.status ?? drone.status, flightMode, ...linkFlags(rt) });
  const feature = rt?.position ? nearestSiteFeature(features, rt.position.lat, rt.position.lng) : null;
  const chip = statusChip({
    phase,
    ageSec: phase === 'link_lost' ? linkLostAgeSec(rt, serverNow()) : undefined,
    etaSec: numericField(telemetry, ['rth_eta_sec', 'rthEtaSec', 'eta_sec']),
  });
  const video = useRealtimeStore((state) => state.videoFramesByDrone[drone.id]);
  const summary = useFreshness(
    'dronePosition',
    rt?.position
      ? {
          capturedAt: rt.position.capturedAt,
          receivedAt: rt.position.receivedAt,
          sourceConnected: connected,
          exists: true,
          removed: false,
        }
      : { exists: false, removed: !drone.attached },
  );
  useFreshness('droneTelemetry', {
    capturedAt: rt?.lastTelemetryAt,
    receivedAt: rt?.lastTelemetryAt,
    sourceConnected: connected,
    exists: Boolean(rt),
    removed: false,
  });

  return (
    <article className="drone-card" data-drone-id={drone.id}>
      <button type="button" className="drone-row drone-open" data-drone-open onClick={onOpen}>
        {video?.data ? (
          <img src={video.data} alt="" className="drone-thumb" />
        ) : (
          <span className="drone-icon-box">
            <Icon name="drone" size={18} />
          </span>
        )}
        <span className="drone-copy">
          <strong>{drone.name}</strong>
          <small>
            {drone.model} · {phaseLabel(phase)} · {batterySummary(telemetry)}
          </small>
          <small className="drone-activity">{describeActivity(phase, flightMode, feature)}</small>
          {pins.length > 0 && (
            <small className="drone-pins">
              {pins
                .filter((key) => telemetry[key])
                .map(
                  (key) =>
                    `${telemetry[key]?.label ?? prettifyFieldKey(key)} ${formatTelemetryValue(telemetry[key]!.value, telemetry[key]?.unit)}`,
                )
                .join(' · ')}
            </small>
          )}
        </span>
        <span className="drone-row-freshness">
          <FreshnessBadge
            state={summary.state}
            ageMs={summary.ageMs}
            reason={summary.reason}
            compact
            title={summary.label}
          />
          <OldReading stale={summary.state === 'disconnected'} />
        </span>
      </button>
      {chip && <span className={`drone-status-chip drone-status-${phase}`}>{chip}</span>}
    </article>
  );
}

export function DroneInventory({
  incidentId,
  sessionToken,
  known,
  busyDroneId,
  onAttach,
}: {
  incidentId?: string;
  sessionToken?: string | null;
  known: Map<string, MergedDroneView>;
  busyDroneId: string | null;
  onAttach: (droneId: string) => void;
}) {
  const availableQuery = useQuery({
    queryKey: ['incident-drones-available', incidentId],
    queryFn: () => getAvailableIncidentDrones(incidentId!, sessionToken!),
    enabled: Boolean(incidentId && sessionToken),
    refetchInterval: 2_000,
    retry: false,
  });
  const unattached = (availableQuery.data?.drones ?? []).filter(
    (candidate) => !candidate.attached && !known.has(candidate.id),
  );
  return (
    <div className="drone-inventory" aria-label="Available simulator drones">
      {availableQuery.isPending ? (
        <p className="panel-empty-state">Checking simulator inventory…</p>
      ) : unattached.length === 0 ? (
        <p className="panel-empty-state">No unattached simulator drones available.</p>
      ) : (
        unattached.map((candidate) => (
          <div className="drone-inventory-row" key={candidate.id} data-available-drone-id={candidate.id}>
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
              onClick={() => onAttach(candidate.id)}
            >
              {busyDroneId === candidate.id ? 'Attaching…' : 'Attach'}
            </button>
          </div>
        ))
      )}
    </div>
  );
}

export function mergeDrones(
  drones: IncidentDrone[],
  realtimeDrones: Record<string, DroneState>,
): Map<string, MergedDroneView> {
  const merged = new Map<string, MergedDroneView>();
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
  return merged;
}

export function sourceConnected(drone: MergedDroneView): boolean {
  const status = drone.realtime?.status ?? drone.status;
  return drone.attached && status !== 'disconnected' && status !== 'offline';
}
