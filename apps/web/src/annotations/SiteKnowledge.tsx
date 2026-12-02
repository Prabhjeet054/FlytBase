import {
  KNOWLEDGE_LABELS,
  SITE_HAZARD_CATEGORIES,
  isCriticalKnowledge,
  knowledgeWarnings,
  type AnnotationState,
  type ParticipantState,
} from '@lir/shared';
import { useEffect, useMemo, useState } from 'react';
import type { SiteFeature } from '../api';
import { Icon } from '../components/Icon';
import { clockTime } from '../map/peopleModel';
import { useRealtimeStore } from '../realtime';

function authorTitle(author: ParticipantState | undefined): string {
  if (!author) return 'site staff';
  const title = author.team ?? author.organization;
  return title ? `${title} ${author.displayName}` : author.displayName;
}

/** The warning text: what, from whom, when. */
export function knowledgeWarningText(
  item: AnnotationState,
  author: ParticipantState | undefined,
  reason: 'near' | 'sector',
  sectorCallsign?: string,
): string {
  const where = reason === 'near' ? 'Warning near you' : `Warning in your sector${sectorCallsign ? ` ${sectorCallsign}` : ''}`;
  return `${where}: ${item.note ?? item.label} (from ${authorTitle(author)}, ${clockTime(item.createdAt)})`;
}

/**
 * Tells an on-scene person about critical site knowledge before they need it:
 * within 30 m, or in a sector their team is assigned. Shown once per item;
 * "Got it" records a receipt.
 */
export function KnowledgeWatcher({
  selfParticipantId,
  onAck,
}: {
  selfParticipantId?: string;
  onAck: (annotationId: string) => void;
}) {
  const incident = useRealtimeStore((state) => state.incidentState);
  const [handled, setHandled] = useState<ReadonlySet<string>>(new Set());
  const me = selfParticipantId ? incident.participants[selfParticipantId] : undefined;
  const acknowledged = useMemo(() => {
    const ids = new Set(handled);
    for (const [subjectId, byParticipant] of Object.entries(incident.receipts)) {
      if (selfParticipantId && byParticipant[selfParticipantId]?.ackedAt) ids.add(subjectId);
    }
    return ids;
  }, [handled, incident.receipts, selfParticipantId]);
  const onScene = me && me.role !== 'remote' && me.role !== 'operator';
  const warning = onScene
    ? knowledgeWarnings({
        annotations: incident.annotations,
        position: me.position ?? null,
        team: me.team ?? null,
        acknowledged,
      })[0]
    : undefined;
  const warningId = warning?.item.id;

  useEffect(() => {
    if (!warningId) return;
    navigator.vibrate?.([300, 150, 300]);
  }, [warningId]);

  if (!warning) return null;
  const sector =
    warning.reason === 'sector'
      ? Object.values(incident.annotations).find(
          (annotation) =>
            annotation.category === 'search_sector' &&
            annotation.status === 'active' &&
            annotation.assignedTeam === me?.team,
        )
      : undefined;
  return (
    <div className="knowledge-warning" role="alert" data-knowledge-warning={warning.item.id}>
      <Icon name="alert" size={22} />
      <p>
        {knowledgeWarningText(
          warning.item,
          incident.participants[warning.item.createdBy],
          warning.reason,
          sector?.callsign,
        )}
      </p>
      <button
        type="button"
        className="button button-primary"
        onClick={() => {
          setHandled((current) => new Set([...current, warning.item.id]));
          onAck(warning.item.id);
        }}
      >
        Got it
      </button>
    </div>
  );
}

/** Command's list of critical site knowledge, with who has acknowledged each. */
export function KnowledgeList({
  features,
  participantNames,
  canPromote,
  onPromote,
  onSelect,
  onClose,
}: {
  features: readonly SiteFeature[];
  participantNames: Record<string, string>;
  canPromote: boolean;
  onPromote: (feature: SiteFeature) => Promise<void>;
  onSelect: (annotationId: string) => void;
  onClose: () => void;
}) {
  const annotations = useRealtimeStore((state) => state.incidentState.annotations);
  const receipts = useRealtimeStore((state) => state.incidentState.receipts);
  const participants = useRealtimeStore((state) => state.incidentState.participants);
  const [busy, setBusy] = useState<string | null>(null);
  const items = Object.values(annotations)
    .filter(isCriticalKnowledge)
    .sort((left, right) => right.createdAt - left.createdAt);
  const promoted = new Set(items.flatMap((item) => (item.structureRef ? [item.structureRef] : [])));
  const siteHazards = features.filter(
    (feature) =>
      SITE_HAZARD_CATEGORIES.has(feature.properties.category) &&
      feature.geometry.type === 'Polygon' &&
      !promoted.has(feature.properties.label),
  );
  const nameOf = (id: string) => participantNames[id] ?? participants[id]?.displayName ?? 'Someone';
  return (
    <section className="knowledge-list map-card" aria-label="Site warnings" data-knowledge-list>
      <header className="annotation-composer-head">
        <h3>Critical site knowledge</h3>
        <button type="button" className="text-button" onClick={onClose}>
          Close
        </button>
      </header>
      {items.length === 0 && <p className="annotation-help">No critical site knowledge yet.</p>}
      <ul>
        {items.map((item) => {
          const acked = Object.values(receipts[item.id] ?? {})
            .filter((receipt) => receipt.ackedAt !== undefined)
            .map((receipt) => nameOf(receipt.participantId));
          return (
            <li key={item.id} data-knowledge-item={item.id}>
              <button type="button" className="text-button" onClick={() => onSelect(item.id)}>
                <strong>{item.note ?? item.label}</strong>
              </button>
              <small>
                {item.knowledgeType ? KNOWLEDGE_LABELS[item.knowledgeType] : 'Hazard'} · from {nameOf(item.createdBy)} ·{' '}
                {clockTime(item.createdAt)}
              </small>
              <small data-knowledge-acks={acked.length}>
                {acked.length ? `Acknowledged by ${acked.join(', ')}` : 'Nobody has acknowledged yet'}
              </small>
            </li>
          );
        })}
      </ul>
      {canPromote && siteHazards.length > 0 && (
        <>
          <h4>Hazards on the site plan</h4>
          <ul>
            {siteHazards.map((feature) => (
              <li key={feature.properties.label} data-site-hazard={feature.properties.label}>
                <span>{feature.properties.label}</span>
                <button
                  type="button"
                  className="button button-secondary"
                  disabled={busy === feature.properties.label}
                  onClick={() => {
                    setBusy(feature.properties.label);
                    void onPromote(feature).finally(() => setBusy(null));
                  }}
                >
                  Make active warning
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
