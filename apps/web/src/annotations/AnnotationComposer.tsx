import {
  CATEGORY_KINDS,
  canCreateCategory,
  validateAnnotationGeometry,
  type AnnotationCategory,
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
}: {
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
        if (!drawn) return true;
        if (drawn.structureRef) return category === 'structure' || category === 'hazard';
        return CATEGORY_KINDS[category].includes(drawn.kind);
      }),
    [drawn, role],
  );
  const [category, setCategory] = useState<AnnotationCategory>('hazard');
  const [label, setLabel] = useState('');
  const [severity, setSeverity] = useState<Severity>('caution');
  const [team, setTeam] = useState('');

  useEffect(() => {
    if (!drawn) return;
    const first = drawn.structureRef ? 'structure' : allowed[0];
    if (first && !allowed.includes(category)) setCategory(first);
    if (drawn.structureRef) setCategory('structure');
  }, [allowed, category, drawn]);

  const localCheck = drawn
    ? validateAnnotationGeometry(drawn.kind, drawn.geometry, { radiusM: drawn.radiusM })
    : null;
  const problem = error ?? (localCheck && !localCheck.ok ? localCheck.reason : null);

  if (!drawn) {
    return (
      <section className="annotation-composer map-card" aria-label="Add to the map">
        <header className="annotation-composer-head">
          <h3>Add to the map</h3>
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

  const structureLabel = drawn.structureRef
    ? `${drawn.structureRef} ${label || 'at risk of failure'}`
    : label;

  return (
    <form
      className="annotation-composer map-card"
      aria-label="Describe the annotation"
      onSubmit={(event) => {
        event.preventDefault();
        if (problem || busy) return;
        const finalLabel = (drawn.structureRef ? structureLabel : label).trim();
        if (!finalLabel) return;
        onSubmit({
          kind: drawn.kind,
          category,
          label: finalLabel,
          geometry: drawn.geometry,
          ...(drawn.radiusM !== undefined ? { style: { radiusM: drawn.radiusM } } : {}),
          severity,
          ...(drawn.structureRef ? { structureRef: drawn.structureRef } : {}),
          ...(category === 'search_sector' && team ? { assignedTeam: team } : {}),
        });
      }}
    >
      <header className="annotation-composer-head">
        <h3>{drawn.structureRef ? `Mark ${drawn.structureRef}` : 'What is this?'}</h3>
        <button type="button" className="icon-button" aria-label="Cancel annotation" onClick={onCancel}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <fieldset className="annotation-categories">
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
          disabled={busy || Boolean(problem) || !(drawn.structureRef ? true : label.trim())}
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
