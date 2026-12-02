import type { AnnotationCategory, AnnotationKind } from '../schemas/annotation.js';
import type { ParticipantRole } from '../schemas/participant.js';

/**
 * Who may create or change each annotation category (FR-4.3, P4).
 * Anyone on the incident can drop pins, notes and hazards. Boundaries that
 * direct people (no-go zones, the incident area, search sector assignments)
 * belong to command. See docs/DECISIONS.md.
 */
export const COMMAND_ROLES: readonly ParticipantRole[] = ['owner', 'commander'];

export const CATEGORY_EDITORS: Partial<Record<AnnotationCategory, readonly ParticipantRole[]>> = {
  no_go: COMMAND_ROLES,
  search_sector: COMMAND_ROLES,
  // Prompt 31: the drone operator keeps the incident area current as it spreads.
  incident_area: ['owner', 'commander', 'operator'],
};

export function canCreateCategory(role: string, category: AnnotationCategory): boolean {
  const allowed = CATEGORY_EDITORS[category];
  return !allowed || allowed.includes(role as ParticipantRole);
}

/** Changing an annotation: its author, or command, as long as the category allows the role. */
export function canEditAnnotation(
  role: string,
  participantId: string,
  annotation: { category: AnnotationCategory; createdBy: string },
): boolean {
  if (!canCreateCategory(role, annotation.category)) return false;
  if (CATEGORY_EDITORS[annotation.category]) return true;
  return annotation.createdBy === participantId || COMMAND_ROLES.includes(role as ParticipantRole);
}

export const CATEGORY_CALLSIGN_PREFIX: Record<AnnotationCategory, string> = {
  hazard: 'H',
  no_go: 'Z',
  staging: 'P',
  search_sector: 'S',
  structure: 'T',
  person: 'R',
  access_route: 'A',
  note: 'N',
  incident_area: 'I',
};

/** The next callsign for a category: one more than the highest used so far ("H-3"). */
export function nextCallsign(
  category: AnnotationCategory,
  existing: Iterable<{ category: AnnotationCategory; callsign?: string }>,
): string {
  const prefix = CATEGORY_CALLSIGN_PREFIX[category];
  let highest = 0;
  for (const annotation of existing) {
    if (annotation.category !== category || !annotation.callsign) continue;
    const match = /^([A-Z])-(\d+)$/.exec(annotation.callsign);
    if (match?.[1] === prefix) highest = Math.max(highest, Number(match[2]));
  }
  return `${prefix}-${highest + 1}`;
}

/** Find `#Z-2` style references in free text. */
export function callsignReferences(text: string): string[] {
  return Array.from(text.matchAll(/#([HZPSTRANI]-\d+)\b/g), (match) => match[1]!);
}

/** Geometry kinds each category may be drawn with. */
export const CATEGORY_KINDS: Record<AnnotationCategory, readonly AnnotationKind[]> = {
  hazard: ['point', 'polygon', 'circle'],
  no_go: ['polygon', 'circle', 'line'],
  staging: ['point'],
  search_sector: ['polygon'],
  structure: ['polygon'],
  person: ['point'],
  access_route: ['line'],
  note: ['point'],
  incident_area: ['polygon'],
};
