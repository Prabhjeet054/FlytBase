import { describe, expect, it } from 'vitest';
import { canonicalJson, eventHash } from './hash.js';

describe('canonicalJson', () => {
  it('sorts object keys and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: true, c: undefined } })).toBe('{"a":{"d":true},"b":1}');
  });
});

describe('eventHash', () => {
  it('is stable for the same material regardless of payload key order', () => {
    const first = eventHash({
      prevHash: '',
      seq: 1,
      type: 'invite.revoked',
      recordedAt: 10,
      payload: { inviteId: '11111111-1111-4111-8111-111111111111' },
    });
    const second = eventHash({
      prevHash: '',
      seq: 1,
      type: 'invite.revoked',
      recordedAt: 10,
      payload: { inviteId: '11111111-1111-4111-8111-111111111111' },
    });
    const reordered = eventHash({
      prevHash: '',
      seq: 1,
      type: 'invite.revoked',
      recordedAt: 10,
      payload: { extra: undefined, inviteId: '11111111-1111-4111-8111-111111111111' },
    });
    expect(first).toBe(second);
    expect(first).toBe(reordered);
    expect(first).toMatch(/^[a-f0-9]{64}$/);
  });
});
