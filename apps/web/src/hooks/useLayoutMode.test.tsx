// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useLayoutMode } from './useLayoutMode';

afterEach(cleanup);

function setViewportWidth(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

describe('useLayoutMode', () => {
  it.each([
    { width: 360, expected: 'phone' },
    { width: 800, expected: 'tablet' },
    { width: 1280, expected: 'desktop' },
  ])('returns $expected at $widthpx', ({ width, expected }) => {
    setViewportWidth(width);

    const { result } = renderHook(() => useLayoutMode());

    expect(result.current).toBe(expected);
  });

  it('updates the layout when the viewport is resized', () => {
    setViewportWidth(360);
    const { result } = renderHook(() => useLayoutMode());

    act(() => {
      setViewportWidth(800);
      window.dispatchEvent(new Event('resize'));
    });

    expect(result.current).toBe('tablet');
  });
});
