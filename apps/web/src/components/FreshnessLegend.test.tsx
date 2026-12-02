// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it } from 'vitest';
import { IncidentStatusBar } from './IncidentStatusBar';

afterEach(cleanup);

describe('FreshnessLegend from IncidentStatusBar', () => {
  it('opens and closes the "What do these mean?" freshness legend from the status bar', () => {
    const now = 1_700_000_000_000;
    render(
      <IncidentStatusBar
        serverTime={now}
        incident={{
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Substation fire',
          type: 'fire',
          siteId: 'park',
          location: { lat: 37.4, lng: -121.9 },
          status: 'active',
          createdAt: now - 12_000,
          ownerParticipantId: '22222222-2222-4222-8222-222222222222',
        }}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'What do these mean?' });
    expect(
      screen.queryByRole('dialog', { name: 'Freshness indicator legend' }),
    ).not.toBeInTheDocument();

    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Freshness indicator legend' });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent('Live');
    expect(dialog).toHaveTextContent('4s behind');
    expect(dialog).toHaveTextContent('2 min old');
    expect(dialog).toHaveTextContent('Disconnected');
    expect(dialog).toHaveTextContent('not available');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(
      screen.queryByRole('dialog', { name: 'Freshness indicator legend' }),
    ).not.toBeInTheDocument();
  });
});
