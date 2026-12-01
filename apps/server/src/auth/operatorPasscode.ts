import { createHash, timingSafeEqual } from 'node:crypto';

/** Compare a supplied passcode with OPERATOR_PASSCODE without leaking the length. */
export function checkOperatorPasscode(input: string, expected: string): boolean {
  const inputDigest = createHash('sha256').update(input).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(inputDigest, expectedDigest);
}
