import { useEffect, useState } from 'react';
import type { IncidentSummary } from '../api';
import { serverNow, useRealtimeStore } from '../realtime';
import { FreshnessLegend } from './FreshnessLegend';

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
}: {
  incident: IncidentSummary;
  serverTime: number;
  compact?: boolean;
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

  return (
    <div
      className={`incident-status-bar ${compact ? 'compact' : ''}`}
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
    </div>
  );
}
