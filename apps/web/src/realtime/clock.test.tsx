// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PeopleRoster } from '../components/PeopleRoster';
import {
  ClockSyncTracker,
  computeClockOffset,
  computeClockSample,
  resetClockSync,
  serverNow,
} from './clock';

afterEach(() => {
  cleanup();
  resetClockSync();
  vi.restoreAllMocks();
});

describe('clock sync', () => {
  it('computes offset = serverTime + RTT/2 - t1 and keeps median of lowest-RTT samples', () => {
    const samples = [
      computeClockSample(1_000, 1_510, 1_020), // rtt 20, offset +500
      computeClockSample(2_000, 2_515, 2_030), // rtt 30, offset +500
      computeClockSample(3_000, 3_505, 3_010), // rtt 10, offset +500
      computeClockSample(4_000, 4_100, 4_600), // rtt 600 (spike outlier), offset -200
      computeClockSample(5_000, 5_000, 5_900), // rtt 900 (spike outlier), offset -450
    ];

    // Lowest 3 RTT samples are rtt 10, 20, 30 -> median offset is 500
    expect(computeClockOffset(samples)).toBe(500);
  });

  it('computes offset within 100ms of -7 minutes for simulated pings with 50-400ms RTTs', () => {
    const sevenMinutesMs = 7 * 60_000;
    const trueServerBase = 1_700_000_000_000;
    // Simulated RTTs (50-400ms) with mild jitter/asymmetry on the low-RTT samples
    const simulatedPings = [
      { rtt: 400, serverTimeDelta: 120 }, // high RTT outlier
      { rtt: 80, serverTimeDelta: 40 },
      { rtt: 50, serverTimeDelta: 25 },
      { rtt: 320, serverTimeDelta: 190 }, // high RTT outlier
      { rtt: 60, serverTimeDelta: 30 },
    ];

    const samples = simulatedPings.map((ping, index) => {
      const trueT0 = trueServerBase + index * 1_000;
      const t0 = trueT0 + sevenMinutesMs;
      const t1 = t0 + ping.rtt;
      const serverTime = trueT0 + ping.serverTimeDelta;
      return computeClockSample(t0, serverTime, t1);
    });

    const computed = computeClockOffset(samples);
    expect(Math.abs(computed - -sevenMinutesMs)).toBeLessThanOrEqual(100);
  });

  it('shows correct ages on a phone whose local clock is wrong by +1 hour', () => {
    const trueServerTime = 1_700_000_000_000;
    const phoneSkewMs = 3_600_000; // Phone clock is 1 hour fast

    vi.spyOn(Date, 'now').mockImplementation(() => trueServerTime + phoneSkewMs);

    const tracker = new ClockSyncTracker(true);
    for (let i = 0; i < 5; i += 1) {
      const t0 = Date.now();
      const t1 = t0 + 20;
      tracker.addSample(t0, trueServerTime + 10, t1);
    }

    expect(tracker.getOffsetMs()).toBe(-phoneSkewMs);
    expect(serverNow()).toBe(trueServerTime);

    const recordedAt10sAgo = trueServerTime - 10_000;
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PeopleRoster
            incidentId="inc-1"
            incidentLocation={{ lat: 0, lng: 0 }}
            sessionToken="tok"
            participants={[
              {
                id: 'p-1',
                displayName: 'Field 1',
                organization: 'Fire',
                role: 'field',
                joinedAt: recordedAt10sAgo - 60_000,
                leftAt: null,
                presenceStatus: 'connected',
                lastHeartbeatAt: recordedAt10sAgo,
                batteryPercent: 85,
                deviceKind: 'phone',
                lastSeenAt: recordedAt10sAgo,
                joinMs: null,
                position: {
                  lat: 0,
                  lng: 0,
                  source: 'gps',
                  recordedAt: recordedAt10sAgo,
                },
                isSelf: true,
              },
            ]}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText('Position 10s ago')).toBeInTheDocument();
  });
});
