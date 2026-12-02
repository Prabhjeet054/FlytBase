// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { realtimeStore } from '../realtime';
import { ConnectionBanner } from './ConnectionBanner';

describe('ConnectionBanner', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    realtimeStore.getState().reset('inc-1');
  });

  afterEach(() => {
    cleanup();
    realtimeStore.getState().reset(null);
  });

  it('stays hidden when connection is good', () => {
    realtimeStore.getState().setConnectionState('connected', 'good');
    const { container } = render(<ConnectionBanner />);
    expect(container.querySelector('.connection-banner')).not.toBeInTheDocument();
  });

  it('shows amber slow-connection banner when quality is poor', () => {
    realtimeStore.getState().setConnectionState('connected', 'poor');
    render(<ConnectionBanner />);

    const banner = screen.getByRole('status');
    expect(banner).toHaveClass('connection-banner-poor');
    expect(banner).toHaveTextContent('Slow connection — some info may be behind');
  });

  it('shows red offline banner with last known HH:MM timestamp when offline', () => {
    const sampleDate = new Date(2026, 11, 2, 2, 14, 0);
    realtimeStore.setState({
      connectionState: 'connected',
      connectionTouched: true,
      quality: 'good',
      lastEventAt: sampleDate.getTime(),
    });

    const { rerender } = render(<ConnectionBanner />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    act(() => {
      realtimeStore.getState().setConnectionState('offline', 'offline');
    });
    rerender(<ConnectionBanner />);

    const banner = screen.getByRole('status');
    expect(banner).toHaveClass('connection-banner-offline');
    expect(banner).toHaveTextContent("You're offline — showing last known info from 02:14");
  });
});
