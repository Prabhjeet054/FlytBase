// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realtimeStore } from '../realtime';
import { FreshnessBadge, type FreshnessState } from './FreshnessBadge';

beforeEach(() => {
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    value: true,
  });
  realtimeStore.getState().reset(null);
});

afterEach(() => {
  cleanup();
  realtimeStore.getState().reset(null);
});

const freshnessCases: {
  state: FreshnessState;
  ageMs?: number;
  expectedText: string;
  icon?: string;
  accessibleName: string;
}[] = [
  {
    state: 'live',
    expectedText: 'Live',
    accessibleName: 'Data freshness: Live, updating in real time.',
  },
  {
    state: 'delayed',
    ageMs: 4_000,
    expectedText: 'Delayed4s behind',
    icon: 'clock',
    accessibleName: 'Data freshness: Delayed, 4s behind.',
  },
  {
    state: 'stale',
    ageMs: 120_000,
    expectedText: 'Stale2 min old',
    icon: 'hourglass',
    accessibleName: 'Data freshness: Stale, data is 2 min old.',
  },
  {
    state: 'disconnected',
    expectedText: 'Disconnected',
    icon: 'brokenLink',
    accessibleName: 'Data freshness: Disconnected, connection lost.',
  },
  {
    state: 'unavailable',
    expectedText: '—not available',
    accessibleName: 'Data freshness: Unavailable, data is not available.',
  },
];

describe('FreshnessBadge', () => {
  it.each(freshnessCases)(
    'shows the $state icon, word, age, and full-sentence aria-label',
    ({ state, ageMs, expectedText, icon, accessibleName }) => {
      const { container } = render(<FreshnessBadge state={state} ageMs={ageMs} />);
      const badge = container.querySelector('.freshness');

      expect(badge).toHaveAccessibleName(accessibleName);
      expect(badge).toHaveTextContent(expectedText);

      if (state === 'live') {
        expect(badge?.querySelector('.freshness-live-dot')).toBeInTheDocument();
      } else if (icon) {
        expect(badge?.querySelector('svg')).toHaveAttribute('data-icon', icon);
      } else {
        expect(badge?.querySelector('.freshness-dash')).toHaveTextContent('—');
      }
    },
  );

  it('omits the age phrase in compact mode', () => {
    const fourSecondsMs = 4 * 1_000;
    const { container } = render(<FreshnessBadge state="delayed" ageMs={fourSecondsMs} compact />);
    const badge = container.querySelector('.freshness');
    expect(badge).toHaveTextContent('Delayed');
    expect(badge).not.toHaveTextContent('4s behind');
    expect(badge).toHaveAccessibleName('Data freshness: Delayed, 4s behind.');
  });

  it('switches automatically to Disconnected styling when viewer goes offline', () => {
    realtimeStore.getState().reset('inc-1');
    realtimeStore.getState().setConnectionState('connected');

    const { container } = render(<FreshnessBadge state="live" />);
    expect(container.querySelector('.freshness')).toHaveClass('freshness-live');

    act(() => {
      realtimeStore.getState().setConnectionState('offline');
    });

    const badge = container.querySelector('.freshness');
    expect(badge).toHaveClass('freshness-disconnected');
    expect(badge).toHaveTextContent('Disconnected');
    expect(badge?.querySelector('svg')).toHaveAttribute('data-icon', 'brokenLink');
    expect(badge).toHaveAccessibleName('Data freshness: Disconnected, you are offline.');
  });
});
