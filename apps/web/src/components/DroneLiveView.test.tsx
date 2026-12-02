// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { DroneState } from '@lir/shared';
import { createInitialState } from '@lir/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { realtimeStore } from '../realtime';
import { DroneLiveView } from './DroneLiveView';

const droneId = 'd0000001-0000-4000-8000-000000000001';
const now = Date.now();

function seed(capturedAt: number) {
  const drone: DroneState = {
    id: droneId,
    name: 'M30T Alpha',
    model: 'm30t',
    source: 'sim',
    capabilities: ['video.rgb', 'video.thermal'],
    status: 'flying',
    lastTelemetryAt: capturedAt,
    attached: true,
    telemetry: {},
    warnings: [
      {
        name: 'detection',
        seq: 3,
        occurredAt: capturedAt,
        recordedAt: capturedAt,
        detection: {
          label: 'person',
          confidence: 0.92,
          lat: 37.39982,
          lng: -121.90043,
          streamId: 'thermal',
          bbox: { x: 0.4, y: 0.3, width: 0.2, height: 0.2 },
        },
      },
    ],
    streamState: 'live',
    position: { lat: 37.4, lng: -121.9, headingDeg: 0, capturedAt, receivedAt: capturedAt },
    camera: {
      altM: 100,
      headingDeg: 0,
      gimbalPitchDeg: -90,
      gimbalYawDeg: 0,
      fovHDeg: 80,
      fovVDeg: 60,
      zoom: 1,
      streamKind: 'thermal',
      capturedAt,
      receivedAt: capturedAt,
    },
  };
  realtimeStore.setState({
    incidentState: { ...createInitialState(), drones: { [droneId]: drone } },
    videoFramesByDrone: {},
    videoFramesByStream: {
      [`${droneId}:thermal`]: {
        droneId,
        streamId: 'thermal',
        capturedAt,
        receivedAt: capturedAt,
        data: 'data:image/jpeg;base64,aaaa',
        frameCount: 1,
        recentArrivalTimes: [capturedAt],
      },
    },
    pausedVideoByDrone: {},
  });
}

afterEach(() => {
  cleanup();
  realtimeStore.getState().reset();
});

describe('DroneLiveView', () => {
  it('greys a frame that is older than 4 seconds and keeps the frozen stripes', () => {
    seed(now - 5_000);
    const view = render(<DroneLiveView droneId={droneId} phone={false} features={[]} />);
    expect(view.container.querySelector('.video-frame-stale')).toBeTruthy();
    expect(view.container.querySelector('.video-frame-stripes')).toBeTruthy();
    expect(screen.getByText(/FROZEN/)).toBeInTheDocument();
  });

  it('switches the viewed stream without sending a camera command', () => {
    seed(now);
    const view = render(<DroneLiveView droneId={droneId} phone={false} features={[]} />);
    expect(view.container.querySelector('[data-live-stream="thermal"]')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'RGB' }));
    expect(view.container.querySelector('[data-live-stream="rgb"]')).toBeTruthy();
  });

  it('turns a tap into a ground point with mark and share actions', () => {
    seed(now);
    const view = render(<DroneLiveView droneId={droneId} phone={false} features={[]} />);
    const stage = view.container.querySelector('.live-view-stage') as HTMLElement;
    stage.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 200,
        height: 100,
        right: 200,
        bottom: 100,
        x: 0,
        y: 0,
        toJSON() {},
      }) as DOMRect;
    fireEvent.pointerUp(stage, { clientX: 100, clientY: 50 });
    expect(screen.getByRole('button', { name: 'Mark this place' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Share this view' })).toBeInTheDocument();
  });

  it('opens detection actions from a box on the frame', () => {
    seed(now);
    render(
      <DroneLiveView
        droneId={droneId}
        phone={false}
        features={[
          {
            type: 'Feature',
            properties: { label: 'Building B', category: 'building' },
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-121.90055, 37.39972],
                  [-121.90031, 37.39972],
                  [-121.90031, 37.39993],
                  [-121.90055, 37.39993],
                  [-121.90055, 37.39972],
                ],
              ],
            },
          },
        ]}
        gateFallback={{ lat: 37.39935, lng: -121.90082 }}
      />,
    );
    fireEvent.pointerUp(screen.getByRole('button', { name: /Person \(thermal, 92%\)/ }));
    expect(screen.getByRole('button', { name: 'Send to Paramedics' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Directions from gate' }));
    expect(screen.getByText(/bearing/)).toBeInTheDocument();
  });

  it('goes full screen on the first phone tap', () => {
    seed(now);
    const view = render(<DroneLiveView droneId={droneId} phone features={[]} />);
    const stage = view.container.querySelector('.live-view-stage') as HTMLElement;
    fireEvent.pointerUp(stage, { clientX: 10, clientY: 10 });
    expect(view.container.querySelector('.drone-live-fullscreen')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark this place' })).not.toBeInTheDocument();
  });
});
