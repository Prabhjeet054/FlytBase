// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { FreshnessBadge, type FreshnessState } from './FreshnessBadge';

afterEach(cleanup);

const freshnessCases: {
  state: FreshnessState;
  label: string;
  icon: string;
  accessibleName: string;
}[] = [
  { state: 'live', label: 'Live', icon: 'activity', accessibleName: 'Data freshness: Live' },
  { state: 'delayed', label: 'Delayed', icon: 'clock', accessibleName: 'Data freshness: Delayed' },
  { state: 'stale', label: 'Stale', icon: 'alert', accessibleName: 'Data freshness: Stale' },
  {
    state: 'disconnected',
    label: 'Disconnected',
    icon: 'wifi',
    accessibleName: 'Data freshness: Disconnected',
  },
  {
    state: 'unavailable',
    label: '— Unavailable',
    icon: 'close',
    accessibleName: 'Data freshness: Unavailable',
  },
];

describe('FreshnessBadge', () => {
  it.each(freshnessCases)(
    'shows the $state icon and text',
    ({ state, label, icon, accessibleName }) => {
      const { container } = render(<FreshnessBadge state={state} />);
      const badge = container.querySelector('.freshness');
      const statusIcon = badge?.querySelector('svg');

      expect(badge).toHaveAccessibleName(accessibleName);
      expect(badge).toHaveTextContent(label);
      expect(statusIcon).toHaveAttribute('data-icon', icon);
    },
  );
});
