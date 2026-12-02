import type { AnnotationKind, Geometry } from '@lir/shared';

export type DrawTool = 'point' | 'line' | 'polygon' | 'circle' | 'feature';

export interface DrawResult {
  kind: AnnotationKind;
  geometry: Geometry;
  radiusM?: number;
  /** Set when the user tapped a site feature ("Tank 3") instead of drawing. */
  structureRef?: string;
}

export const TOOL_FOR_KIND: Record<AnnotationKind, DrawTool> = {
  point: 'point',
  line: 'line',
  polygon: 'polygon',
  circle: 'circle',
};

export const TOOL_LABELS: Record<DrawTool, string> = {
  point: 'Pin',
  line: 'Line',
  polygon: 'Area',
  circle: 'Circle',
  feature: 'Pick a building or tank',
};

export const TOOL_HELP: Record<DrawTool, string> = {
  point: 'Tap the map where it is.',
  line: 'Tap each point of the line, then tap the last point again to finish.',
  polygon: 'Tap each corner, then tap the first corner again to close the area.',
  circle: 'Tap the centre, then tap again at the edge.',
  feature: 'Tap the building, tank or structure on the map.',
};

export interface DrawSession {
  /** Resolves with the drawn shape, or null when cancelled. */
  result: Promise<DrawResult | null>;
  cancel: () => void;
}

export type StartDraw = (tool: DrawTool) => DrawSession;
