export const MAX_PINNED_FIELDS = 3;

function storageKey(droneId: string): string {
  return `lir.drone-pins.${droneId}`;
}

export function readPinnedFields(droneId: string): string[] {
  try {
    const raw = localStorage.getItem(storageKey(droneId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, MAX_PINNED_FIELDS);
  } catch {
    return [];
  }
}

export function writePinnedFields(droneId: string, keys: readonly string[]): string[] {
  const next = keys.slice(0, MAX_PINNED_FIELDS);
  try {
    localStorage.setItem(storageKey(droneId), JSON.stringify(next));
  } catch {
    // Private mode can reject storage; the in-memory list still updates.
  }
  return next;
}

export function togglePinnedField(droneId: string, fieldKey: string): string[] {
  const current = readPinnedFields(droneId);
  if (current.includes(fieldKey)) return writePinnedFields(droneId, current.filter((key) => key !== fieldKey));
  if (current.length >= MAX_PINNED_FIELDS) return current;
  return writePinnedFields(droneId, [...current, fieldKey]);
}
