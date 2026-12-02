// @vitest-environment jsdom

import { createInitialState, footprintForDrone, type DroneState } from '@lir/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realtimeStore } from '../realtime';
import MapCanvas from './MapCanvas';
import { droneColor } from './droneMapModel';

const droneId = '33333333-3333-4333-8333-333333333331';

function cameraDrone(now: number, ageMs: number): DroneState {
  return {
    id: droneId,
    name: 'Drone 2',
    model: 'Dock Drone M30T',
    source: 'csi',
    capabilities: [],
    status: 'flying',
    lastTelemetryAt: now - ageMs,
    attached: true,
    telemetry: {},
    position: {
      lat: 37.4,
      lng: -121.9,
      headingDeg: 90,
      capturedAt: now - ageMs,
      receivedAt: now - ageMs,
    },
    camera: {
      altM: 82,
      headingDeg: 90,
      gimbalPitchDeg: -90,
      gimbalYawDeg: 0,
      fovHDeg: 60,
      fovVDeg: 40,
      zoom: 1,
      streamKind: 'thermal',
      capturedAt: now - ageMs,
      receivedAt: now - ageMs,
    },
    streamState: 'live',
    warnings: [],
  };
}

describe('MapCanvas drones', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      width: 540,
      height: 440,
      bottom: 440,
      right: 540,
      toJSON() {
        return {};
      },
    });
    realtimeStore.getState().reset(null);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    realtimeStore.getState().reset(null);
  });

  it('draws a heading marker, altitude, footprint, and fading trail', () => {
    const now = Date.now();
    const drone = cameraDrone(now, 400);
    const state = createInitialState();
    state.drones[droneId] = drone;
    realtimeStore.setState({ incidentState: state });
    const onSelectDrone = vi.fn();
    const { container, getByRole } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MapCanvas
          location={{ lat: 37.4, lng: -121.9 }}
          onSelectDrone={onSelectDrone}
          dronePositions={[
            {
              id: drone.id,
              name: drone.name,
              lat: drone.position!.lat,
              lng: drone.position!.lng,
              headingDeg: 90,
              altM: 82,
              capturedAt: drone.position!.capturedAt,
              receivedAt: drone.position!.receivedAt,
              cameraCapturedAt: drone.camera!.capturedAt,
              cameraReceivedAt: drone.camera!.receivedAt,
              sourceConnected: true,
              color: droneColor(drone.id),
              footprint: footprintForDrone(drone),
              trail: [
                { lat: 37.3999, lng: -121.9002, capturedAt: now - 20_000 },
                { lat: 37.4, lng: -121.9, capturedAt: now },
              ],
            },
          ]}
        />
      </QueryClientProvider>,
    );

    const marker = getByRole('button', { name: /Drone 2, 82 m, heading 90/ });
    expect(marker.querySelector('.drone-map-icon')).toHaveStyle({ transform: 'rotate(90deg)' });
    expect(container.querySelector('[data-drone-footprint] polygon')).toBeTruthy();
    expect(container.querySelector('[data-footprint-freshness="live"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-drone-trail] line').length).toBeGreaterThan(0);

    fireEvent.click(container.querySelector('.map-canvas')!, { clientX: 270, clientY: 220 });
    expect(container.querySelector('.map-seen-popup')).toHaveTextContent(
      'Seen now by: Drone 2 (thermal)',
    );

    fireEvent.click(marker);
    expect(onSelectDrone).toHaveBeenCalledWith(droneId);
  });

  it('draws a stale footprint as a dashed last view', () => {
    const now = Date.now();
    const drone = cameraDrone(now, 40_000);
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MapCanvas
          location={{ lat: 37.4, lng: -121.9 }}
          dronePositions={[
            {
              id: drone.id,
              name: drone.name,
              lat: 37.4,
              lng: -121.9,
              altM: 82,
              capturedAt: now - 40_000,
              receivedAt: now - 40_000,
              cameraCapturedAt: now - 40_000,
              cameraReceivedAt: now - 40_000,
              sourceConnected: true,
              footprint: footprintForDrone(drone),
            },
          ]}
        />
      </QueryClientProvider>,
    );

    const footprint = container.querySelector('[data-drone-footprint]');
    expect(footprint).toHaveClass('drone-footprint-stale');
    expect(footprint).toHaveAttribute('data-footprint-freshness', 'stale');
    expect(footprint).toHaveTextContent(/last view \d+s ago/);

    fireEvent.click(container.querySelector('.map-canvas')!, { clientX: 20, clientY: 20 });
    expect(container.querySelector('.map-seen-popup')).toHaveTextContent('No drone sees this now');
  });
});
