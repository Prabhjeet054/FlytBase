// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realtimeStore } from '../realtime';
import { VideoFrameContainer } from './VideoFrameOverlay';

describe('VideoFrameContainer', () => {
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

  it('renders no overlay banner when live', () => {
    const { container } = render(
      <VideoFrameContainer state="live" ageMs={500}>
        <img src="/drone-frame.jpg" alt="Drone camera" />
      </VideoFrameContainer>,
    );

    expect(screen.getByAltText('Drone camera')).toBeInTheDocument();
    expect(container.querySelector('.video-frame-container')).toHaveAttribute(
      'data-freshness',
      'live',
    );
    expect(container.querySelector('.video-frame-overlay')).not.toBeInTheDocument();
  });

  it('overlays DELAYED banner inside the image container', () => {
    const { container } = render(
      <VideoFrameContainer state="delayed" ageMs={3_000}>
        <img src="/drone-frame.jpg" alt="Drone camera" />
      </VideoFrameContainer>,
    );

    const frame = container.querySelector('.video-frame-container');
    const overlay = frame?.querySelector('.video-frame-overlay');
    expect(overlay).toBeInTheDocument();
    expect(overlay).toHaveTextContent('DELAYED 3s');
  });

  it('overlays FROZEN banner with diagonal stripes and grayscale container class when stale', () => {
    const { container } = render(
      <VideoFrameContainer state="stale" ageMs={32_000}>
        <img src="/drone-frame.jpg" alt="Drone camera" />
      </VideoFrameContainer>,
    );

    const frame = container.querySelector('.video-frame-container');
    expect(frame).toHaveClass('video-frame-stale');
    expect(frame?.querySelector('.video-frame-stripes')).toBeInTheDocument();
    expect(frame?.querySelector('.video-frame-overlay')).toHaveTextContent(
      'FROZEN — last frame 32s ago',
    );
  });

  it('overlays NO SIGNAL when disconnected/unavailable or when viewer goes offline', () => {
    realtimeStore.getState().reset('inc-1');
    realtimeStore.getState().setConnectionState('connected', 'good');

    const { container, rerender } = render(
      <VideoFrameContainer state="disconnected">
        <img src="/drone-frame.jpg" alt="Drone camera" />
      </VideoFrameContainer>,
    );

    expect(container.querySelector('.video-frame-overlay')).toHaveTextContent('NO SIGNAL');

    rerender(
      <VideoFrameContainer state="live" ageMs={100}>
        <img src="/drone-frame.jpg" alt="Drone camera" />
      </VideoFrameContainer>,
    );
    expect(container.querySelector('.video-frame-overlay')).not.toBeInTheDocument();

    act(() => {
      realtimeStore.getState().setConnectionState('offline', 'offline');
    });

    expect(container.querySelector('.video-frame-container')).toHaveAttribute(
      'data-freshness',
      'disconnected',
    );
    expect(container.querySelector('.video-frame-overlay')).toHaveTextContent('NO SIGNAL');
  });
});
