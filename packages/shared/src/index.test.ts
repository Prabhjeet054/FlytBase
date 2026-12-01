import { describe, expect, it } from 'vitest';
import { SHARED_OK, sharedPackageName } from './index';

describe('shared package', () => {
  it('is published to apps as @lir/shared', () => {
    expect(sharedPackageName).toBe('@lir/shared');
  });

  it('exports SHARED_OK', () => {
    expect(SHARED_OK).toBe(true);
  });
});
