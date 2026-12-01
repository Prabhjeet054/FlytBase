import { incidentEventSchema, type IncidentEvent } from '@lir/shared';
import { describe, expect, it } from 'vitest';
import { eventHash } from './hash.js';
import { verifyChainRows } from './verifyChain.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const inviteId = '44444444-4444-4444-8444-444444444444';

function event(seq: number, prevHash: string, recordedAt: number): IncidentEvent {
  const payload = { inviteId };
  const hash = eventHash({ prevHash, seq, type: 'invite.revoked', recordedAt, payload });
  return incidentEventSchema.parse({
    seq,
    incidentId,
    type: 'invite.revoked',
    actor: { kind: 'system', id: 'system' },
    occurredAt: recordedAt,
    recordedAt,
    prevHash,
    hash,
    payload,
  });
}

describe('verifyChainRows', () => {
  it('accepts an empty log and a linked pair', () => {
    expect(verifyChainRows([])).toEqual({ ok: true });
    const first = event(1, '', 10);
    const second = event(2, first.hash, 11);
    expect(verifyChainRows([first, second])).toEqual({ ok: true });
  });

  it('reports the sequence where the hash or the link breaks', () => {
    const first = event(1, '', 10);
    const second = event(2, first.hash, 11);
    const tampered = { ...second, payload: { inviteId: '55555555-5555-4555-8555-555555555555' } };
    expect(verifyChainRows([first, tampered])).toEqual({ ok: false, brokenAtSeq: 2 });
    const gapped = event(3, first.hash, 12);
    expect(verifyChainRows([first, gapped])).toEqual({ ok: false, brokenAtSeq: 3 });
  });
});
