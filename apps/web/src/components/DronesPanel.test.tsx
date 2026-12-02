// @vitest-environment jsdom

import { act, cleanup, render, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom/vitest';
import type { IncidentEvent, IncidentState } from '@lir/shared';
import { buildState } from '@lir/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realtimeStore, resetClockSync } from '../realtime';
import { DronesPanel } from './DronesPanel';

const incidentId = '11111111-1111-4111-8111-111111111111';
const droneId = '22222222-2222-4222-8222-222222222222';
const ownerId = '33333333-3333-4333-8333-333333333333';

function buildDroneState(positionAgeMs: number, batteryAgeMs: number, now: number): IncidentState {
  const events: IncidentEvent[] = [
    {
      seq: 1,
      incidentId,
      type: 'drone.registered',
      actor: { kind: 'system', id: 'sim' },
      occurredAt: now - 20_000,
      recordedAt: now - 20_000,
      prevHash: '',
      hash: 'h1',
      payload: {
        id: droneId,
        name: 'Falcon 1',
        model: 'Matrice 350',
        source: 'sim',
        capabilities: ['thermal'],
        status: 'active',
        lastTelemetryAt: now - positionAgeMs,
      },
    },
    {
      seq: 2,
      incidentId,
      type: 'drone.telemetry.sampled',
      actor: { kind: 'drone', id: droneId },
      occurredAt: now - batteryAgeMs,
      recordedAt: now - batteryAgeMs + 50,
      prevHash: 'h1',
      hash: 'h2',
      payload: {
        droneId,
        capturedAt: now - batteryAgeMs,
        receivedAt: now - batteryAgeMs + 50,
        fields: {
          battery: { value: 64, unit: '%', label: 'Battery' },
        },
      },
    },
    {
      seq: 3,
      incidentId,
      type: 'position.sampled',
      actor: { kind: 'drone', id: droneId },
      occurredAt: now - positionAgeMs,
      recordedAt: now - positionAgeMs + 50,
      prevHash: 'h2',
      hash: 'h3',
      payload: {
        droneId,
        lat: 37.4,
        lng: -121.9,
        capturedAt: now - positionAgeMs,
        receivedAt: now - positionAgeMs + 50,
      },
    },
  ];
  return buildState(events);
}

describe('DronesPanel per-field telemetry freshness', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    realtimeStore.getState().reset(incidentId);
    realtimeStore.getState().setConnectionState('connected');
    resetClockSync();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    realtimeStore.getState().reset(null);
    resetClockSync();
  });

  it('shows battery as Stale while position stays Live when only position keeps updating', () => {
    const now = Date.now();
    realtimeStore.getState().applySnapshot(buildDroneState(500, 8_000, now), 3);

    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <DronesPanel
          drones={[
            {
              id: droneId,
              name: 'Falcon 1',
              model: 'Matrice 350',
              source: 'sim',
              capabilities: ['thermal'],
              status: 'active',
              lastTelemetryAt: now - 500,
              attachedAt: now - 20_000,
            },
          ]}
        />
      </QueryClientProvider>,
    );

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-drone-open]')?.click();
    });

    const positionRow = container.querySelector('[data-metric="position"]') as HTMLElement;
    const batteryRow = container.querySelector('[data-telemetry-field="battery"]') as HTMLElement;

    expect(positionRow).toBeInTheDocument();
    expect(batteryRow).toBeInTheDocument();
    expect(within(positionRow).getByLabelText(/^Data freshness: Live/)).toHaveTextContent('Live');
    const batteryBadge = within(batteryRow).getByLabelText(/^Data freshness: Stale/);
    expect(batteryBadge).toHaveTextContent('Stale');
    expect(batteryBadge).toHaveTextContent('8s old');

    // Position updates 4s later while battery remains frozen
    act(() => {
      vi.advanceTimersByTime(4_000);
      realtimeStore.getState().applyEvent({
        seq: 4,
        incidentId,
        type: 'position.sampled',
        actor: { kind: 'participant', id: ownerId },
        occurredAt: now + 3_800,
        recordedAt: now + 3_850,
        prevHash: 'h3',
        hash: 'h4',
        payload: {
          droneId,
          lat: 37.401,
          lng: -121.901,
          capturedAt: now + 3_800,
          receivedAt: now + 3_850,
        },
      });
    });

    expect(within(positionRow).getByLabelText(/^Data freshness: Live/)).toHaveTextContent('Live');
    expect(batteryBadge).toHaveTextContent('12s old');
  });

  it('displays unknown telemetry fields as-is and switches badges to Disconnected on link_lost', () => {
    const now = Date.now();
    realtimeStore.getState().applySnapshot(buildDroneState(200, 200, now), 3);

    act(() => {
      realtimeStore.getState().applyEvent({
        seq: 4,
        incidentId,
        type: 'drone.telemetry.sampled',
        actor: { kind: 'system', id: 'csi' },
        occurredAt: now + 100,
        recordedAt: now + 100,
        prevHash: 'h3',
        hash: 'h4',
        payload: {
          droneId,
          capturedAt: now + 100,
          receivedAt: now + 100,
          fields: {
            lidarRangeM: { value: 42.5, unit: 'm' },
            payloadTempC: { value: 78, unit: 'C', label: 'Payload Temp', severity: 'warn' },
          },
        },
      });
    });

    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <DronesPanel
          drones={[
            {
              id: droneId,
              name: 'Falcon 1',
              model: 'Matrice 350',
              source: 'csi:sim-1',
              capabilities: ['video.rgb'],
              status: 'connected',
              lastTelemetryAt: now + 100,
              attachedAt: now - 20_000,
            },
          ]}
        />
      </QueryClientProvider>,
    );

    act(() => {
      container.querySelector<HTMLButtonElement>('[data-drone-open]')?.click();
    });

    const lidarRow = container.querySelector('[data-telemetry-field="lidarRangeM"]') as HTMLElement;
    const tempRow = container.querySelector('[data-telemetry-field="payloadTempC"]') as HTMLElement;
    expect(lidarRow).toHaveTextContent('Lidar Range M');
    expect(lidarRow).toHaveTextContent('42.5 m');
    expect(tempRow).toHaveTextContent('Payload Temp');
    expect(tempRow).toHaveTextContent('78 C');
    expect(within(lidarRow).getByLabelText(/^Data freshness: Live/)).toHaveTextContent('Live');

    act(() => {
      realtimeStore.getState().applyEvent({
        seq: 5,
        incidentId,
        type: 'drone.event',
        actor: { kind: 'system', id: 'csi' },
        occurredAt: now + 5_200,
        recordedAt: now + 5_200,
        prevHash: 'h4',
        hash: 'h5',
        payload: { droneId, name: 'link_lost', detail: 'No telemetry received for 5 s' },
      });
    });

    expect(within(lidarRow).getByLabelText(/^Data freshness: Disconnected/)).toHaveTextContent(
      'Disconnected',
    );
    expect(lidarRow).toHaveTextContent('42.5 m');
    expect(lidarRow).toHaveTextContent('old');
  });

  it('renders three arbitrary telemetry sets, including nested keys and nulls', () => {
    const now = Date.now();
    const errors: unknown[][] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    const sets = arbitraryFieldSets(3, 0x5eed);

    try {
      for (const fields of sets) {
        realtimeStore.getState().reset(incidentId);
        realtimeStore.getState().setConnectionState('connected');
        realtimeStore.getState().applySnapshot(stateWithFields(fields, now), 3);

        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        const view = render(
          <QueryClientProvider client={queryClient}>
            <DronesPanel
              drones={[
                {
                  id: droneId,
                  name: 'Falcon 1',
                  model: 'Matrice 350',
                  source: 'sim',
                  capabilities: [],
                  status: 'connected',
                  lastTelemetryAt: now,
                  attachedAt: now,
                },
              ]}
            />
          </QueryClientProvider>,
        );
        act(() => {
          view.container.querySelector<HTMLButtonElement>('[data-drone-open]')?.click();
        });

        const rows = [...view.container.querySelectorAll<HTMLElement>('[data-telemetry-field]')];
        expect(rows.map((row) => row.dataset.telemetryField).sort()).toEqual(Object.keys(fields).sort());
        for (const row of rows) {
          expect(row.querySelectorAll('.freshness')).toHaveLength(1);
          const key = row.dataset.telemetryField ?? '';
          if (fields[key]?.value === null) expect(row).toHaveTextContent('—');
        }
        expect(view.container.querySelector('[data-error]')).toBeNull();
        view.unmount();
      }
    } finally {
      spy.mockRestore();
    }

    expect(errors).toEqual([]);
  });
});

function stateWithFields(
  fields: Record<string, { value: number | string | boolean | null; unit?: string }>,
  now: number,
): IncidentState {
  const events: IncidentEvent[] = [
    {
      seq: 1,
      incidentId,
      type: 'drone.registered',
      actor: { kind: 'system', id: 'sim' },
      occurredAt: now,
      recordedAt: now,
      prevHash: '',
      hash: 'reg',
      payload: {
        id: droneId,
        name: 'Falcon 1',
        model: 'Matrice 350',
        source: 'sim',
        capabilities: [],
        status: 'active',
        lastTelemetryAt: now,
      },
    },
    {
      seq: 2,
      incidentId,
      type: 'drone.telemetry.sampled',
      actor: { kind: 'drone', id: droneId },
      occurredAt: now,
      recordedAt: now,
      prevHash: 'reg',
      hash: 'tel',
      payload: { droneId, capturedAt: now, receivedAt: now, fields },
    },
  ];
  return buildState(events);
}

function arbitraryFieldSets(
  count: number,
  seed: number,
): Array<Record<string, { value: number | string | boolean | null; unit?: string }>> {
  const random = mulberry32(seed);
  const nests = ['payload.camera', 'sensors.lidar', 'env.wind', 'link.radio', 'gimbal.yaw'];
  const leaves = ['range_m', 'tempC', 'enabled', 'quality', 'note'];
  return Array.from({ length: count }, (_, setIndex) => {
    const size = 4 + Math.floor(random() * 4);
    const fields: Record<string, { value: number | string | boolean | null; unit?: string }> = {};
    for (let index = 0; index < size; index += 1) {
      const key = `${nests[(setIndex + index) % nests.length]}.${leaves[index % leaves.length]}_${setIndex}${index}`;
      const kind = Math.floor(random() * 4);
      if (kind === 0) fields[key] = { value: null };
      else if (kind === 1) fields[key] = { value: random() > 0.5 };
      else if (kind === 2) fields[key] = { value: Math.round(random() * 1000) / 10, unit: 'm' };
      else fields[key] = { value: `reading-${setIndex}-${index}` };
    }
    fields[`payload.nested.null_${setIndex}`] = { value: null };
    return fields;
  });
}

function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
