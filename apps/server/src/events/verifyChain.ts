import type { IncidentEvent } from '@lir/shared';
import { eventHash } from './hash.js';

export type ChainVerification = { ok: true } | { ok: false; brokenAtSeq: number };

export function verifyChainRows(events: readonly IncidentEvent[]): ChainVerification {
  let prevHash = '';
  let expectedSeq = 1;
  for (const event of events) {
    if (event.seq !== expectedSeq || event.prevHash !== prevHash) {
      return { ok: false, brokenAtSeq: event.seq };
    }
    const hash = eventHash({
      prevHash: event.prevHash,
      seq: event.seq,
      type: event.type,
      recordedAt: event.recordedAt,
      payload: event.payload,
    });
    if (hash !== event.hash) return { ok: false, brokenAtSeq: event.seq };
    prevHash = event.hash;
    expectedSeq += 1;
  }
  return { ok: true };
}
