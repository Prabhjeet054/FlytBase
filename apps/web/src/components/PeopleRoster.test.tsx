// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import type { IncidentStateParticipant } from '../api';
import { PeopleRoster } from './PeopleRoster';

afterEach(cleanup);

function makeParticipant(
  overrides: Partial<IncidentStateParticipant> &
    Pick<IncidentStateParticipant, 'id' | 'displayName' | 'organization' | 'role'>,
): IncidentStateParticipant {
  return {
    joinedAt: 1,
    leftAt: null,
    presenceStatus: 'connected',
    lastHeartbeatAt: 1,
    batteryPercent: null,
    deviceKind: 'phone',
    lastSeenAt: 1,
    joinMs: null,
    position: null,
    isSelf: false,
    ...overrides,
  };
}

describe('PeopleRoster', () => {
  it('groups active people and filters remote and left participants', () => {
    const participants = [
      makeParticipant({
        id: 'owner',
        displayName: 'Operator',
        organization: 'Operations',
        role: 'owner',
        isSelf: true,
        deviceKind: 'desktop',
        team: 'Crew 1 East',
        batteryPercent: 94,
      }),
      makeParticipant({
        id: 'field',
        displayName: 'Asha',
        organization: 'Fire',
        role: 'field',
        team: 'Crew 1 East',
      }),
      makeParticipant({
        id: 'remote',
        displayName: 'Sam',
        organization: 'Fire',
        role: 'remote',
      }),
      makeParticipant({
        id: 'left',
        displayName: 'Pat',
        organization: 'Police',
        role: 'field',
        leftAt: 1,
        presenceStatus: 'disconnected',
      }),
    ];
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PeopleRoster
            incidentId="incident-1"
            incidentLocation={{ lat: 0, lng: 0 }}
            participants={participants}
            teams={[{ name: 'Crew 1 East', capacity: 4 }]}
            sessionToken="owner-token"
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText('Crew 1 East: 2/2 live')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Left' })).toBeInTheDocument();
    expect(screen.getByText('Pat')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remote' }));
    expect(screen.getByText('Sam')).toBeInTheDocument();
    expect(screen.queryByText('Asha')).not.toBeInTheDocument();
    expect(screen.queryByText('Pat')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Left' }));
    expect(screen.getByText('Pat')).toBeInTheDocument();
    expect(screen.queryByText('Sam')).not.toBeInTheDocument();
    expect(screen.queryByText('Asha')).not.toBeInTheDocument();
  });
});
