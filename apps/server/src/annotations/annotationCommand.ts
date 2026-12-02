import { randomUUID } from 'node:crypto';
import {
  CATEGORY_EDITORS,
  canCreateCategory,
  canEditAnnotation,
  findSectorOverlap,
  nextCallsign,
  validateAnnotationGeometry,
  type Annotation,
  type AnnotationState,
  type ParticipantRole,
  type SectorOverlap,
} from '@lir/shared';
import type { z } from 'zod';
import type { annotationSubmitCommandPayloadSchema } from '@lir/shared';

export type AnnotationSubmit = z.infer<typeof annotationSubmitCommandPayloadSchema>;

/** A refusal the socket and REST paths both turn into their own error shapes. */
export class AnnotationRejected extends Error {
  constructor(
    readonly code: 'forbidden' | 'not_found' | 'invalid_payload' | 'conflict',
    message: string,
    /** For overlapping search sectors: the ground two sectors would share. */
    readonly overlap?: SectorOverlap,
  ) {
    super(message);
    this.name = 'AnnotationRejected';
  }
}

function commandRoleLabel(category: Annotation['category']): string {
  const roles = CATEGORY_EDITORS[category] ?? [];
  return roles.map((role) => `${role}s`).join(' and ');
}

/**
 * Check and build an annotation create/update. One rule for the socket command
 * and the REST endpoint (FR-4.3): category permissions, geometry validation,
 * versioning (supersedesId) and callsigns.
 */
export function buildAnnotationEvent(input: {
  annotations: Record<string, AnnotationState>;
  role: ParticipantRole | string;
  participantId: string;
  incidentId: string;
  payload: AnnotationSubmit;
  now: number;
}): { eventType: 'annotation.created' | 'annotation.updated'; payload: Annotation } {
  const { annotations, role, participantId, payload } = input;
  const supersedesId = payload.supersedesId;
  const superseded = supersedesId ? annotations[supersedesId] : undefined;
  if (supersedesId && !superseded) {
    throw new AnnotationRejected('not_found', 'Superseded annotation was not found.');
  }
  if (!canCreateCategory(role, payload.category)) {
    throw new AnnotationRejected(
      'forbidden',
      `Only ${commandRoleLabel(payload.category)} may create or change ${payload.category.replace('_', '-')} annotations.`,
    );
  }
  if (superseded) {
    if (!canEditAnnotation(role, participantId, superseded)) {
      throw new AnnotationRejected('forbidden', 'You may only change annotations you created.');
    }
    if (superseded.status !== 'active') {
      throw new AnnotationRejected('conflict', 'This annotation has already been replaced or removed.');
    }
  }
  if (superseded && superseded.category !== payload.category) {
    throw new AnnotationRejected('invalid_payload', 'A new version must keep the same category.');
  }
  const check = validateAnnotationGeometry(payload.kind, payload.geometry, payload.style);
  if (!check.ok) throw new AnnotationRejected('invalid_payload', check.reason);
  if (payload.category === 'no_go' && payload.kind === 'line' && !payload.forbiddenSide) {
    throw new AnnotationRejected('invalid_payload', 'Choose which side of the line is forbidden.');
  }
  if (payload.category === 'search_sector' && payload.geometry.type === 'Polygon') {
    const overlap = findSectorOverlap(
      payload.geometry.coordinates[0] ?? [],
      Object.values(annotations),
      supersedesId,
    );
    if (overlap) {
      throw new AnnotationRejected(
        'conflict',
        `This sector overlaps ${overlap.callsign ?? 'another sector'} by ${Math.round(overlap.areaM2)} m². Sectors cannot overlap.`,
        overlap,
      );
    }
  }

  const { id, ...rest } = payload;
  const callsign =
    superseded?.callsign ?? payload.callsign ?? nextCallsign(payload.category, Object.values(annotations));
  return {
    eventType: superseded ? 'annotation.updated' : 'annotation.created',
    payload: {
      ...rest,
      callsign,
      id: id ?? randomUUID(),
      incidentId: input.incidentId,
      version: superseded ? superseded.version + 1 : 1,
      status: 'active',
      createdBy: participantId,
      createdAt: input.now,
    },
  };
}

export function checkAnnotationRemoval(input: {
  annotations: Record<string, AnnotationState>;
  role: ParticipantRole | string;
  participantId: string;
  annotationId: string;
}): AnnotationState {
  const existing = input.annotations[input.annotationId];
  if (!existing) throw new AnnotationRejected('not_found', 'Annotation not found.');
  if (!canEditAnnotation(input.role, input.participantId, existing)) {
    throw new AnnotationRejected(
      'forbidden',
      CATEGORY_EDITORS[existing.category]
        ? `Only ${commandRoleLabel(existing.category)} may remove ${existing.category.replace('_', '-')} annotations.`
        : 'You may only remove annotations you created.',
    );
  }
  return existing;
}
