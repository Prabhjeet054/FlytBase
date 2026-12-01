import { incidentEventSchema, type IncidentEventType } from '@lir/shared';
import type { z } from 'zod';

type EventOption = {
  shape: {
    type: { value: string };
    payload: z.ZodType;
  };
};

function options(): EventOption[] {
  return incidentEventSchema.options as unknown as EventOption[];
}

export function isIncidentEventType(type: string): type is IncidentEventType {
  return options().some((option) => option.shape.type.value === type);
}

export function payloadSchemaFor(type: IncidentEventType): z.ZodType {
  const match = options().find((option) => option.shape.type.value === type);
  if (!match) throw new Error(`Unknown event type ${type}`);
  return match.shape.payload;
}
