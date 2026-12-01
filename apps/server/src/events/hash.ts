import { createHash } from 'node:crypto';

/** Stable JSON: object keys sorted, undefined dropped, array order kept. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const child = (value as Record<string, unknown>)[key];
    if (child !== undefined) sorted[key] = canonicalize(child);
  }
  return sorted;
}

export function eventHash(input: {
  prevHash: string;
  seq: number;
  type: string;
  recordedAt: number;
  payload: unknown;
}): string {
  const material =
    input.prevHash +
    String(input.seq) +
    input.type +
    String(input.recordedAt) +
    canonicalJson(input.payload);
  return createHash('sha256').update(material).digest('hex');
}
