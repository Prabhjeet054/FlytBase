import {
  CATEGORY_KINDS,
  KNOWLEDGE_LABELS,
  KNOWLEDGE_TYPES,
  type KnowledgeType,
  assessStaging,
  canCreateCategory,
  type RoadLike,
  type WindReading,
  validateAnnotationGeometry,
  type AnnotationCategory,
  type AnnotationState,
} from '@lir/shared';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../components/Icon';
import {
  CATEGORY_ORDER,
  CATEGORY_STYLES,
  LABEL_SUGGESTIONS,
  SEVERITY_LABELS,
  type Severity,
} from './annotationModel';
import { TOOL_HELP, TOOL_LABELS, type DrawResult, type DrawTool } from './drawTypes';

export interface AnnotationDraft {
  kind: DrawResult['kind'];
  category: AnnotationCategory;
  label: string;
  geometry: DrawResult['geometry'];
  style?: { radiusM?: number; color?: string };
  severity: Severity;
  structureRef?: string;
  assignedTeam?: string;
  supersedesId?: string;
  forbiddenSide?: 'left' | 'right';
  sectorStatus?: 'unassigned' | 'assigned' | 'searching' | 'cleared' | 'needs_re_search';
  /** Split a drawn search area into this many sectors before saving. */
  split?: { count: number; mode: 'grid' | 'strips' };
  knowledgeType?: KnowledgeType;
  note?: string;
}

const TOOLS: readonly DrawTool[] = ['point', 'line', 'polygon', 'circle', 'feature'];

/**
 * Draw → describe → save. The map does the drawing (Terra Draw); this panel
 * picks the tool, then collects category, label and severity for the shape.
 */
export function AnnotationComposer({
  role,
  teams,
  drawing,
  drawn,
  error,
  busy,
  onPickTool,
  onCancel,
  onSubmit,
  base = null,
  staging,
  knowledge = false,
}: {
  /** "Add site knowledge": a hazard note with a type, written by site staff. */
  knowledge?: boolean;
  /** What the staging helper needs: the incident area, wind and site roads. */
  staging?: {
    areaRing: ReadonlyArray<readonly number[]> | null;
    wind: WindReading | null;
    roads: readonly RoadLike[];
  };
  /** Set when drawing a new version of an existing zone. */
  base?: AnnotationState | null;
  role: string;
  teams: readonly string[];
  drawing: DrawTool | null;
  drawn: DrawResult | null;
  error: string | null;
  busy: boolean;
  onPickTool: (tool: DrawTool) => void;
  onCancel: () => void;
  onSubmit: (draft: AnnotationDraft) => void;
}) {
  const allowed = useMemo(
    () =>
      CATEGORY_ORDER.filter((category) => {
        if (!canCreateCategory(role, category)) return false;
        if (knowledge) return category === 'hazard';
        if (base) return category === base.category;
        if (!drawn) return true;
        if (drawn.structureRef) return category === 'structure' || category === 'hazard';
        return CATEGORY_KINDS[category].includes(drawn.kind);
      }),
    [base, drawn, knowledge, role],
  );
  const [category, setCategory] = useState<AnnotationCategory>(base?.category ?? 'hazard');
  const [label, setLabel] = useState(base?.label ?? '');
  const [severity, setSeverity] = useState<Severity>(
    (base?.severity as Severity) ?? (knowledge ? 'critical' : 'caution'),
  );
  const [knowledgeType, setKnowledgeType] = useState<KnowledgeType>('hazardous_material');
  const [note, setNote] = useState('');
  const [team, setTeam] = useState(base?.assignedTeam ?? '');
  const [forbiddenSide, setForbiddenSide] = useState<'left' | 'right' | null>(
    base?.forbiddenSide ?? null,
  );
  const needsSide = category === 'no_go' && drawn?.kind === 'line';
  const [splitCount, setSplitCount] = useState('1');
  const [splitMode, setSplitMode] = useState<'grid' | 'strips'>('grid');
  const canSplit = category === 'search_sector' && drawn?.kind === 'polygon' && !base;
  const split = canSplit && Number(splitCount) > 1 ? { count: Math.min(48, Math.floor(Number(splitCount))), mode: splitMode } : null;
  const stagingPoint =
    category === 'staging' && drawn?.geometry.type === 'Point'
      ? { lng: drawn.geometry.coordinates[0] ?? 0, lat: drawn.geometry.coordinates[1] ?? 0 }
      : null;
  const assessment =
    stagingPoint && staging?.areaRing
      ? assessStaging({
          candidate: stagingPoint,
          areaRing: staging.areaRing,
          wind: staging.wind,
          roads: staging.roads,
        })
      : null;

  useEffect(() => {
    if (!drawn) return;
    if (knowledge) {
      setCategory('hazard');
      return;
    }
    const first = drawn.structureRef ? 'structure' : allowed[0];
    if (first && !allowed.includes(category)) setCategory(first);
    if (drawn.structureRef) setCategory('structure');
  }, [allowed, category, drawn, knowledge]);

  const localCheck = drawn
    ? validateAnnotationGeometry(drawn.kind, drawn.geometry, { radiusM: drawn.radiusM })
    : null;
  const problem = error ?? (localCheck && !localCheck.ok ? localCheck.reason : null);

  if (!drawn) {
    return (
      <section className="annotation-composer map-card" aria-label="Add to the map">
        <header className="annotation-composer-head">
          <h3>{knowledge ? 'Add site knowledge' : base ? `Redraw ${base.callsign ?? base.label}` : 'Add to the map'}</h3>
          <button type="button" className="icon-button" aria-label="Close drawing" onClick={onCancel}>
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="annotation-tools" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map((tool) => (
            <button
              key={tool}
              type="button"
              className="filter-chip"
              aria-pressed={drawing === tool}
              data-draw-tool={tool}
              onClick={() => onPickTool(tool)}
            >
              {TOOL_LABELS[tool]}
            </button>
          ))}
        </div>
        <p className="annotation-help" role="status">
          {drawing ? TOOL_HELP[drawing] : 'Choose what to draw.'}
        </p>
      </section>
    );
  }

  const structureLabel = knowledge
    ? label.trim() ||
      `${KNOWLEDGE_LABELS[knowledgeType]}${drawn.structureRef ? ` — ${drawn.structureRef}` : ''}`
    : drawn.structureRef
      ? `${drawn.structureRef} ${label || 'at risk of failure'}`
      : label;

  return (
    <form
      className="annotation-composer map-card"
      aria-label="Describe the annotation"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem || busy || (needsSide && !forbiddenSide)) return;
        const finalLabel = (drawn.structureRef || knowledge ? structureLabel : label).trim();
        if (!finalLabel) return;
        if (knowledge && !note.trim()) return;
        onSubmit({
          kind: drawn.kind,
          category,
          label: finalLabel,
          geometry: drawn.geometry,
          ...(drawn.radiusM !== undefined ? { style: { radiusM: drawn.radiusM } } : {}),
          severity,
          ...(drawn.structureRef ? { structureRef: drawn.structureRef } : {}),
          ...(category === 'search_sector' && team ? { assignedTeam: team } : {}),
          ...(base ? { supersedesId: base.id } : {}),
          ...(needsSide && forbiddenSide ? { forbiddenSide } : {}),
          ...(split ? { split } : {}),
          ...(knowledge ? { knowledgeType, note: note.trim() } : {}),
        });
      }}
    >
      <header className="annotation-composer-head">
        <h3>
          {knowledge
            ? `Site knowledge${drawn.structureRef ? `: ${drawn.structureRef}` : ''}`
            : drawn.structureRef
              ? `Mark ${drawn.structureRef}`
              : 'What is this?'}
        </h3>
        <button type="button" className="icon-button" aria-label="Cancel annotation" onClick={onCancel}>
          <Icon name="close" size={16} />
        </button>
      </header>
      {knowledge && (
        <>
          <fieldset className="annotation-categories" data-knowledge-types>
            <legend>Type</legend>
            {KNOWLEDGE_TYPES.map((item) => (
              <button
                key={item}
                type="button"
                className="filter-chip"
                aria-pressed={knowledgeType === item}
                data-knowledge-type={item}
                onClick={() => setKnowledgeType(item)}
              >
                {KNOWLEDGE_LABELS[item]}
              </button>
            ))}
          </fieldset>
          <label className="annotation-field">
            <span>What should responders know?</span>
            <textarea
              id="knowledge-note"
              rows={3}
              maxLength={300}
              value={note}
              placeholder="Solvent store behind the east wall of W2 — do NOT open"
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </>
      )}
      <fieldset className="annotation-categories" hidden={knowledge}>
        <legend>Category</legend>
        {allowed.map((item) => (
          <button
            key={item}
            type="button"
            className="filter-chip"
            aria-pressed={category === item}
            data-category={item}
            onClick={() => setCategory(item)}
          >
            <i style={{ background: CATEGORY_STYLES[item].color }} />
            {CATEGORY_STYLES[item].label}
          </button>
        ))}
      </fieldset>
      <label className="annotation-field">
        <span>{drawn.structureRef ? `${drawn.structureRef} is…` : 'Label'}</span>
        <input
          id="annotation-label"
          value={label}
          maxLength={80}
          list="annotation-label-suggestions"
          placeholder={LABEL_SUGGESTIONS[category][0]}
          onChange={(event) => setLabel(event.target.value)}
        />
        <datalist id="annotation-label-suggestions">
          {LABEL_SUGGESTIONS[category].map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      </label>
      <div className="annotation-suggestions">
        {LABEL_SUGGESTIONS[category].slice(0, 4).map((suggestion) => (
          <button key={suggestion} type="button" className="text-button" onClick={() => setLabel(suggestion)}>
            {suggestion}
          </button>
        ))}
      </div>
      <fieldset className="annotation-severity">
        <legend>Severity</legend>
        {(Object.keys(SEVERITY_LABELS) as Severity[]).map((item) => (
          <button
            key={item}
            type="button"
            className="filter-chip"
            aria-pressed={severity === item}
            onClick={() => setSeverity(item)}
          >
            {SEVERITY_LABELS[item]}
          </button>
        ))}
      </fieldset>
      {stagingPoint && (
        <section className="staging-check" aria-label="Is this a good staging point?" data-staging-check>
          {!assessment ? (
            <p>Draw the incident area first to check this spot against it.</p>
          ) : (
            <ul>
              <li data-check="upwind" data-ok={assessment.upwind ? 'true' : 'false'}>
                {!staging?.wind
                  ? 'Wind unknown — set the wind to check upwind'
                  : assessment.upwind
                    ? `Upwind of the incident (${Math.round(assessment.angleDeg)}° off the wind)`
                    : `Not upwind (${Math.round(assessment.angleDeg)}° off the wind)`}
              </li>
              <li data-check="plume" data-ok={assessment.inPlume ? 'false' : 'true'}>
                {assessment.inPlume ? 'Inside the smoke plume estimate' : 'Outside the smoke plume estimate'}
              </li>
              <li data-check="edge" data-ok={assessment.edgeDistanceM >= 100 ? 'true' : 'false'}>
                {assessment.edgeDistanceM === 0
                  ? 'Inside the incident area'
                  : `${Math.round(assessment.edgeDistanceM)} m from the incident area edge`}
              </li>
              {assessment.road && (
                <li data-check="road" data-ok="true">
                  Nearest access: {assessment.road.label} ({Math.round(assessment.road.distanceM)} m)
                </li>
              )}
            </ul>
          )}
        </section>
      )}
      {needsSide && (
        <fieldset className="annotation-severity" data-forbidden-side-picker>
          <legend>Which side is forbidden? (facing the way you drew the line)</legend>
          <button
            type="button"
            className="filter-chip"
            aria-pressed={forbiddenSide === 'left'}
            data-forbidden-side="left"
            onClick={() => setForbiddenSide('left')}
          >
            ◀ Left side
          </button>
          <button
            type="button"
            className="filter-chip"
            aria-pressed={forbiddenSide === 'right'}
            data-forbidden-side="right"
            onClick={() => setForbiddenSide('right')}
          >
            Right side ▶
          </button>
        </fieldset>
      )}
      {canSplit && (
        <fieldset className="annotation-severity" data-sector-split>
          <legend>Split into sectors</legend>
          <label className="annotation-field split-count">
            <span>How many</span>
            <input
              id="sector-split-count"
              inputMode="numeric"
              value={splitCount}
              onChange={(event) => setSplitCount(event.target.value.replace(/[^0-9]/g, ''))}
            />
          </label>
          {(['grid', 'strips'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className="filter-chip"
              aria-pressed={splitMode === mode}
              data-split-mode={mode}
              onClick={() => setSplitMode(mode)}
            >
              {mode === 'grid' ? 'Grid' : 'Strips'}
            </button>
          ))}
        </fieldset>
      )}
      {category === 'search_sector' && (
        <label className="annotation-field">
          <span>Team</span>
          <select value={team} onChange={(event) => setTeam(event.target.value)}>
            <option value="">Unassigned</option>
            {teams.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
      )}
      {problem && (
        <p className="annotation-error" role="alert">
          {problem}
        </p>
      )}
      <div className="person-card-actions">
        <button
          type="submit"
          className="button button-primary"
          disabled={
            busy ||
            Boolean(problem) ||
            (needsSide && !forbiddenSide) ||
            !(drawn.structureRef ? true : label.trim())
          }
        >
          Save to map
        </button>
        <button type="button" className="button button-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
