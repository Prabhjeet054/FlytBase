/** Ask the incident map to centre on a place (message chips, lists). */
export interface MapFocus {
  lat: number;
  lng: number;
  zoom?: number;
  annotationId?: string;
  token: number;
}

const listeners = new Set<(focus: MapFocus) => void>();

export function focusMap(focus: Omit<MapFocus, 'token'>): void {
  const next = { ...focus, token: Date.now() };
  for (const listener of listeners) listener(next);
}

export function onMapFocus(listener: (focus: MapFocus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
