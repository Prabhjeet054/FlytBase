import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, type RenderResult } from '@testing-library/react';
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
  const ids = [...container.querySelectorAll<HTMLElement>('[data-drone-id]')]
    .map((card) => card.dataset.droneId ?? '')
    .filter((id) => id.length > 0);
  if (ids.length === 0) return [fieldsIn(container)];
  return ids.map((id) => {
    const opener = container.querySelector<HTMLButtonElement>(`[data-drone-id="${id}"] [data-drone-open]`);
    if (!opener) return fieldsIn(container);
    act(() => opener.click());
    const keys = fieldsIn(container);
    const back = container.querySelector<HTMLButtonElement>('[data-drone-back]');
    if (back) act(() => back.click());
    return keys;
  });
}

function fieldsIn(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('[data-telemetry-field]')]
    .map((row) => row.dataset.telemetryField ?? '')
    .filter((key) => key.length > 0)
    .sort();
}
