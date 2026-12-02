import { zoneChangeVerb, type AnnotationState, type IncidentState } from '@lir/shared';
import { useState } from 'react';
import { clockTime } from '../map/peopleModel';
import { useRealtimeStore } from '../realtime';
import { annotationRing } from './annotationModel';

type Shape = { kind: 'ring' | 'line'; points: [number, number][] };

function shapeOf(annotation: AnnotationState): Shape | null {
  const ring = annotationRing(annotation);
  if (ring) return { kind: 'ring', points: ring };
  if (annotation.geometry.type === 'LineString') {
    return {
      kind: 'line',
      points: annotation.geometry.coordinates.map(
        (position) => [position[0] ?? 0, position[1] ?? 0] as [number, number],
      ),
    };
  }
  return null;
}

/** Old (grey, dashed) and new (red) boundary side by side, without a second map. */
export function ZoneMiniMap({
  previous,
  current,
  width = 180,
  height = 120,
}: {
  previous?: AnnotationState;
  current: AnnotationState;
  width?: number;
  height?: number;
}) {
  const shapes = [previous ? shapeOf(previous) : null, shapeOf(current)];
  const all = shapes.flatMap((shape) => shape?.points ?? []);
  if (all.length === 0) return null;
  const lngs = all.map((point) => point[0]);
  const lats = all.map((point) => point[1]);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const latScale = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max((maxLng - minLng) * latScale, 1e-6);
  const spanY = Math.max(maxLat - minLat, 1e-6);
  const pad = 10;
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const project = ([lng, lat]: [number, number]) =>
    `${(pad + (lng - minLng) * latScale * scale).toFixed(1)},${(height - pad - (lat - minLat) * scale).toFixed(1)}`;
  const draw = (shape: Shape | null, className: string) => {
    if (!shape) return null;
    const points = shape.points.map(project).join(' ');
    return shape.kind === 'ring' ? (
      <polygon className={className} points={points} />
    ) : (
      <polyline className={className} points={points} />
    );
  };
  return (
    <svg
      className="zone-mini-map"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={previous ? 'Old boundary in grey, new boundary in red' : 'New boundary in red'}
    >
      {draw(shapes[0] ?? null, 'zone-mini-old')}
      {draw(shapes[1] ?? null, 'zone-mini-new')}
    </svg>
  );
}

export interface PendingZoneChange {
  zone: AnnotationState;
  previous?: AnnotationState;
  headline: string;
}

/**
 * No-go versions this participant still has to confirm: created by someone
 * else, after they joined, and not yet acknowledged with "Seen".
 */
export function pendingZoneChanges(
  state: IncidentState,
  participantId: string | undefined,
): PendingZoneChange[] {
  if (!participantId) return [];
  const me = state.participants[participantId];
  if (!me) return [];
  return Object.values(state.annotations)
    .filter(
      (zone) =>
        zone.category === 'no_go' &&
        zone.status === 'active' &&
        zone.createdBy !== participantId &&
        zone.createdAt >= me.joinedAt &&
        !state.receipts[zone.id]?.[participantId]?.ackedAt,
    )
    .sort((left, right) => left.createdAt - right.createdAt)
    .map((zone) => {
      const previous = zone.supersedesId ? state.annotations[zone.supersedesId] : undefined;
      const name = zone.callsign ?? zone.label;
      const at = clockTime(zone.createdAt);
      const headline = previous
        ? `No-go zone ${name} ${zoneChangeVerb(previous, zone)} at ${at} — old boundary no longer applies`
        : `New no-go zone ${name} at ${at} — ${zone.label}`;
      return { zone, ...(previous ? { previous } : {}), headline };
    });
}

/** The P0 zone banner: it stays until "Seen" is tapped, which sends an ack receipt. */
export function ZoneChangeBanner({
  change,
  remaining,
  onSeen,
}: {
  change: PendingZoneChange;
  remaining: number;
  onSeen: (zoneId: string) => void;
}) {
  return (
    <section
      className="zone-change-banner"
      role="alertdialog"
      aria-live="assertive"
      aria-label={change.headline}
      data-zone-banner={change.zone.id}
    >
      <ZoneMiniMap previous={change.previous} current={change.zone} />
      <div className="zone-change-copy">
        <strong>{change.headline}</strong>
        {change.previous ? (
          <p>The red line is the new edge. The grey dashed line is the old one.</p>
        ) : (
          <p>Keep out of the red area.</p>
        )}
        {remaining > 1 && <small>{remaining - 1} more zone change(s) after this one</small>}
      </div>
      <button
        type="button"
        className="button button-primary zone-seen-button"
        onClick={() => onSeen(change.zone.id)}
      >
        Seen
      </button>
    </section>
  );
}

export interface ReceiptRow {
  participantId: string;
  name: string;
  at?: number;
}

/** Who has confirmed and who has not. Shared by zone changes and urgent messages. */
export function ReceiptList({
  title,
  rows,
  verb = 'seen',
}: {
  title: string;
  rows: readonly ReceiptRow[];
  verb?: string;
}) {
  const done = rows.filter((row) => row.at !== undefined);
  return (
    <section className="receipt-list" aria-label={title} data-receipts={`${done.length}/${rows.length}`}>
      <header>
        <strong>{title}</strong>
        <span className="receipt-count">
          {done.length}/{rows.length} {verb}
        </span>
      </header>
      <ul>
        {rows.map((row) => (
          <li key={row.participantId} data-receipt-done={row.at !== undefined ? 'true' : 'false'}>
            <span>{row.name}</span>
            <time>{row.at !== undefined ? clockTime(row.at) : 'not yet'}</time>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Receipt rows for a zone version: every active participant except its author. */
export function zoneReceiptRows(state: IncidentState, zone: AnnotationState): ReceiptRow[] {
  return Object.values(state.participants)
    .filter(
      (participant) =>
        participant.leftAt === undefined &&
        participant.id !== zone.createdBy &&
        participant.joinedAt <= zone.createdAt,
    )
    .map((participant) => {
      const ackedAt = state.receipts[zone.id]?.[participant.id]?.ackedAt;
      return {
        participantId: participant.id,
        name: participant.displayName,
        ...(ackedAt !== undefined ? { at: ackedAt } : {}),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

/** Shows the oldest unconfirmed no-go change for this participant. */
export function ZoneChangeWatcher({
  selfParticipantId,
  onSeen,
}: {
  selfParticipantId?: string;
  onSeen: (zoneId: string) => void;
}) {
  const incidentState = useRealtimeStore((state) => state.incidentState);
  const [locallySeen, setLocallySeen] = useState<ReadonlySet<string>>(() => new Set());
  const pending = pendingZoneChanges(incidentState, selfParticipantId).filter(
    (change) => !locallySeen.has(change.zone.id),
  );
  const first = pending[0];
  if (!first) return null;
  return (
    <ZoneChangeBanner
      change={first}
      remaining={pending.length}
      onSeen={(zoneId) => {
        setLocallySeen((current) => new Set([...current, zoneId]));
        onSeen(zoneId);
      }}
    />
  );
}
