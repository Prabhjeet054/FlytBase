// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realtimeStore } from '../realtime';
import MapCanvas from './MapCanvas';

describe('MapCanvas freshness marker styles', () => {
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

  it('renders live, delayed, stale, disconnected, and last-known marker visuals', () => {
    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MapCanvas
          location={{ lat: 37.4, lng: -121.9 }}
          participantPositions={[
            {
              id: 'p-live',
              displayName: 'Alpha',
              lat: 37.4005,
              lng: -121.9005,
              source: 'gps',
              freshness: 'live',
              isLastKnown: false,
            },
            {
              id: 'p-delayed',
              displayName: 'Bravo',
              lat: 37.4007,
              lng: -121.9007,
              source: 'gps',
              freshness: 'delayed',
              ageMs: 14_000,
              isLastKnown: false,
            },
            {
              id: 'p-stale',
              displayName: 'Charlie',
              lat: 37.3995,
              lng: -121.8995,
              source: 'gps',
              freshness: 'stale',
              ageMs: 42_000,
              isLastKnown: false,
            },
            {
              id: 'p-disc',
              displayName: 'Delta',
              lat: 37.3992,
              lng: -121.8992,
              source: 'gps',
              freshness: 'disconnected',
              ageMs: 90_000,
              isLastKnown: true,
            },
          ]}
        />
      </QueryClientProvider>,
    );

    const markers = Array.from(container.querySelectorAll('.participant-map-marker'));
    expect(markers).toHaveLength(4);

    const [liveMarker, delayedMarker, staleMarker, discMarker] = markers;

    expect(liveMarker).toHaveClass('freshness-marker-live');
    expect(liveMarker.querySelector('.participant-map-marker-core')).toBeInTheDocument();

    expect(delayedMarker).toHaveClass('freshness-marker-delayed');
    expect(delayedMarker.querySelector('.marker-delayed-ring')).toBeInTheDocument();

    expect(staleMarker).toHaveClass('freshness-marker-stale');
    expect(staleMarker.querySelector('.marker-age-tag')).toHaveTextContent('42s');

    expect(discMarker).toHaveClass('freshness-marker-disconnected');
    expect(discMarker).toHaveClass('freshness-marker-hollow');
    expect(discMarker.querySelector('.participant-map-marker-core')).not.toBeInTheDocument();
    expect(discMarker.querySelector('.marker-disconnected-slash')).toBeInTheDocument();
    expect(discMarker.querySelector('.marker-age-tag')).toHaveTextContent('1m ago');
  });

  it('switches live markers to disconnected styling automatically when viewer is offline', () => {
    realtimeStore.getState().reset('inc-1');
    realtimeStore.getState().setConnectionState('connected', 'good');

    const queryClient = new QueryClient();
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <MapCanvas
          location={{ lat: 37.4, lng: -121.9 }}
          participantPositions={[
            {
              id: 'p-1',
              displayName: 'Echo',
              lat: 37.4005,
              lng: -121.9005,
              source: 'gps',
              freshness: 'live',
              ageMs: 1_000,
              isLastKnown: false,
            },
          ]}
        />
      </QueryClientProvider>,
    );

    expect(container.querySelector('.participant-map-marker')).toHaveAttribute(
      'data-freshness',
      'live',
    );

    act(() => {
      realtimeStore.getState().setConnectionState('offline', 'offline');
    });

    const marker = container.querySelector('.participant-map-marker');
    expect(marker).toHaveAttribute('data-freshness', 'disconnected');
    expect(marker).toHaveClass('freshness-marker-hollow');
    expect(marker?.querySelector('.marker-disconnected-slash')).toBeInTheDocument();
  });
});
