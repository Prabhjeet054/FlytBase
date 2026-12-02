import { dronesSeeingPoint, noGoStatusText, noGoZonesAt } from '@lir/shared';
import { useEffect, useState } from 'react';
import type { IncidentSummary } from '../api';
import { useFreshness } from '../hooks/useFreshness';
import { serverNow, useRealtimeStore } from '../realtime';
import { droneOrdinalName, watchingAreaLabel } from './droneMapModel';
import { FreshnessLegend } from './FreshnessLegend';
import { StagingShortcut } from '../annotations/StagingShortcut';
import { SectorChip } from '../annotations/SectorTools';

function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
}

export function IncidentStatusBar({
  incident,
  serverTime,
  compact = false,
  selfParticipantId,
}: {
  incident: IncidentSummary;
  serverTime: number;
  compact?: boolean;
  selfParticipantId?: string;
}) {
  const clockOffsetMs = useRealtimeStore((state) => state.clockOffsetMs);
  const [serverOffset, setServerOffset] = useState(() => serverTime - Date.now());
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    setServerOffset(clockOffsetMs !== 0 ? clockOffsetMs : serverTime - Date.now());
  }, [clockOffsetMs, serverTime]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const currentServerTime = clockOffsetMs !== 0 ? serverNow() : now + serverOffset;
  const endTime =
    incident.status === 'ended' ? (incident.endedAt ?? serverTime) : currentServerTime;
  const elapsedMilliseconds = endTime - incident.createdAt;
  const elapsed = formatElapsed(elapsedMilliseconds);
  const noGo = useNoGoStatus(selfParticipantId);

  return (
    <div
      className={`incident-status-bar ${compact ? 'compact' : ''} ${noGo ? 'inside-no-go' : ''}`}
      aria-label={`Incident ${incident.title}, ${incident.status}, elapsed ${elapsed}`}
    >
      <span className={`incident-status-pill ${incident.status}`}>
        <span aria-hidden="true">{incident.status === 'active' ? '●' : '■'}</span>
        {incident.status === 'active' ? 'ACTIVE' : 'ENDED'}
      </span>
      <strong>{incident.title}</strong>
      <time
        className="incident-status-elapsed"
        dateTime={`PT${Math.floor(Math.max(0, elapsedMilliseconds) / 1000)}S`}
      >
        {elapsed}
      </time>
      <FreshnessLegend />
      {noGo && (
        <span className="no-go-chip" role="alert" data-no-go-status>
          {noGo}
        </span>
      )}
      <WatchingChip selfParticipantId={selfParticipantId} />
      <StagingShortcut selfParticipantId={selfParticipantId} />
      <SectorChip incidentId={incident.id} selfParticipantId={selfParticipantId} />
    </div>
  );
}

function WatchingChip({ selfParticipantId }: { selfParticipantId?: string }) {
  useFreshness('dronePosition', {
    exists: Boolean(selfParticipantId),
    capturedAt: selfParticipantId ? serverNow() : undefined,
    receivedAt: selfParticipantId ? serverNow() : undefined,
  });
  const incidentState = useRealtimeStore((state) => state.incidentState);
  const position = selfParticipantId
    ? incidentState.participants[selfParticipantId]?.position
    : undefined;
  if (!position) return null;
  const watching = dronesSeeingPoint(incidentState, position.lat, position.lng, serverNow());
  const attachedIds = Object.values(incidentState.drones)
    .filter((drone) => drone.attached)
    .map((drone) => drone.id);
  const label = watchingAreaLabel(
    watching.map((drone) => ({ name: droneOrdinalName(drone.id, attachedIds) })),
  );
  if (!label) return null;
  return <span className="watching-chip">{label}</span>;
}

/** "You are inside No-go Z-1" / "You are past the line Z-2" from my latest position. */
function useNoGoStatus(selfParticipantId?: string): string | null {
  const incidentState = useRealtimeStore((state) => state.incidentState);
  const position = selfParticipantId
    ? incidentState.participants[selfParticipantId]?.position
    : undefined;
  if (!position) return null;
  return noGoStatusText(noGoZonesAt(incidentState.annotations, position));
}
