import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, type RenderResult } from '@testing-library/react';
import { DronesPanel } from '../components/DronesPanel';
import type { IncidentDrone } from '../api';

export function renderFleet(
  incidentId: string,
  sessionToken: string,
  drones: IncidentDrone[],
): RenderResult {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <DronesPanel incidentId={incidentId} sessionToken={sessionToken} drones={drones} />
    </QueryClientProvider>,
  );
}

export function fieldLists(container: HTMLElement): string[][] {
  return [...container.querySelectorAll<HTMLElement>('[data-drone-id]')].map((card) =>
    [...card.querySelectorAll<HTMLElement>('[data-telemetry-field]')]
      .map((row) => row.dataset.telemetryField ?? '')
      .filter((key) => key.length > 0)
      .sort(),
  );
}
