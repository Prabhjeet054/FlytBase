import { areaGrowth, formatAgeWords, type AnnotationState } from '@lir/shared';
import type { ReactNode } from 'react';
import { Icon } from '../components/Icon';
import { clockTime, compassPoint, formatDistance } from '../map/peopleModel';
import { distanceAndBearing } from '../map/peopleModel';
import { CATEGORY_STYLES, SEVERITY_LABELS, annotationPoint, type Severity } from './annotationModel';
import { ReceiptList, type ReceiptRow } from './ZoneChangeBanner';

/** What an annotation says, who set it and when, and what can be done about it. */
export function AnnotationCard({
  annotation,
  authorName,
  now,
  viewer,
  canEdit,
  versionCount,
  onDiscuss,
  onAskDrone,
  onEdit,
  onShowHistory,
  onClose,
  receipts,
  versions = [],
  children,
}: {
  children?: ReactNode;
  /** Every version of this annotation, oldest first. */
  versions?: readonly AnnotationState[];
  /** Command's view of who has confirmed a no-go change. */
  receipts?: readonly ReceiptRow[];
  annotation: AnnotationState;
  authorName: string;
  now: number;
  viewer: { lat: number; lng: number } | null;
  canEdit: boolean;
  versionCount: number;
  onDiscuss: () => void;
  onAskDrone: () => void;
  onEdit?: () => void;
  onShowHistory?: () => void;
  onClose: () => void;
}) {
  const style = CATEGORY_STYLES[annotation.category];
  const point = annotationPoint(annotation);
  const relation = viewer ? distanceAndBearing(viewer, point) : null;
  const ageMs = Math.max(0, now - annotation.createdAt);
  const severity = (annotation.severity ?? 'info') as Severity;
  return (
    <section
      className="annotation-card map-card"
      role="dialog"
      aria-label={`${annotation.callsign ?? ''} ${annotation.label}`.trim()}
      data-annotation-card={annotation.id}
    >
      <header className="annotation-card-head">
        <span className="annotation-card-chip" style={{ background: style.color }}>
          {annotation.callsign ?? style.glyph}
        </span>
        <div>
          <h3>{annotation.label}</h3>
          <p>
            {style.label}
            {annotation.structureRef ? ` · ${annotation.structureRef}` : ''}
            {annotation.assignedTeam ? ` · ${annotation.assignedTeam}` : ''}
          </p>
        </div>
        <button type="button" className="icon-button" aria-label="Close annotation card" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <dl className="person-card-facts">
        <div>
          <dt>Set by</dt>
          <dd data-annotation-author>
            {authorName} · {clockTime(annotation.createdAt)}
          </dd>
        </div>
        <div>
          <dt>Freshness</dt>
          <dd data-annotation-age>set {formatAgeWords(ageMs)} ago</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd>
            v{annotation.version}
            {annotation.status !== 'active' ? ` · ${annotation.status}` : ''}
            {versionCount > 1 && onShowHistory && (
              <button type="button" className="text-button" onClick={onShowHistory}>
                {versionCount} versions
              </button>
            )}
          </dd>
        </div>
        <div>
          <dt>Severity</dt>
          <dd className={`severity-${severity}`}>{SEVERITY_LABELS[severity]}</dd>
        </div>
        <div>
          <dt>Navigate</dt>
          <dd data-annotation-navigate>
            {relation
              ? `${formatDistance(relation.distanceM)} · ${compassPoint(relation.bearingDeg)} (${Math.round(relation.bearingDeg)}°)`
              : 'Share your location to see distance'}
          </dd>
        </div>
      </dl>
      <div className="person-card-actions">
        <button type="button" className="button button-secondary" onClick={onDiscuss}>
          <Icon name="message" size={15} /> Discuss
        </button>
        <button type="button" className="button button-secondary" onClick={onAskDrone}>
          <Icon name="drone" size={15} /> Ask drone to look
        </button>
        {canEdit && onEdit && (
          <button type="button" className="button button-secondary" onClick={onEdit}>
            <Icon name="mapPin" size={15} /> Change boundary
          </button>
        )}
      </div>
      {children}
      {versions.length > 1 && (
        <section className="version-history" aria-label="Version history">
          <strong>History</strong>
          {annotation.category === 'incident_area' &&
            (() => {
              const growth = areaGrowth(versions);
              if (!growth) return null;
              const verb = growth.percent >= 0 ? 'grew' : 'shrank';
              return (
                <p className="area-growth" data-area-growth>
                  area {verb} {Math.abs(growth.percent)}% in {growth.minutes} min
                </p>
              );
            })()}
          <ol data-version-history>
            {versions.map((version) => (
              <li key={version.id} data-version-status={version.status}>
                v{version.version} · {clockTime(version.createdAt)}
                {version.status === 'active' ? ' · current' : ''}
              </li>
            ))}
          </ol>
        </section>
      )}
      {receipts && receipts.length > 0 && (
        <ReceiptList title={`Who has seen ${annotation.callsign ?? 'this zone'}`} rows={receipts} />
      )}
    </section>
  );
}
