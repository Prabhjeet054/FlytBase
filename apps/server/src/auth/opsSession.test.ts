import { describe, expect, it } from 'vitest';
import {
  OPS_SESSION_TTL_SECONDS,
  signOperatorSession,
  verifyOperatorSession,
} from './opsSession.js';

describe('operator sessions', () => {
  it('accepts a signed session until its 12-hour expiry', () => {
    const now = 1_800_000_000_000;
    const token = signOperatorSession('secret', 'Operator', now);

    expect(verifyOperatorSession('secret', token, now)?.displayName).toBe('Operator');
    expect(verifyOperatorSession('secret', token, now + OPS_SESSION_TTL_SECONDS * 1000)).toBeNull();
  });

  it('rejects altered tokens and tokens signed with a different secret', () => {
    const token = signOperatorSession('secret', 'Operator');

    expect(verifyOperatorSession('wrong-secret', token)).toBeNull();
    expect(verifyOperatorSession('secret', `${token}x`)).toBeNull();
  });
});
