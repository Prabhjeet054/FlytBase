import { describe, expect, it } from 'vitest';
import { checkOperatorPasscode } from './operatorPasscode.js';

describe('checkOperatorPasscode', () => {
  it('accepts the configured passcode and rejects anything else', () => {
    expect(checkOperatorPasscode('change-me', 'change-me')).toBe(true);
    expect(checkOperatorPasscode('wrong', 'change-me')).toBe(false);
    expect(checkOperatorPasscode('change-me-longer', 'change-me')).toBe(false);
  });
});
