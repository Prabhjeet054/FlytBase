import { expect, type Locator } from '@playwright/test';

export type FreshnessState = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

const freshnessLabels: Record<FreshnessState, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  disconnected: 'Disconnected',
  unavailable: 'Unavailable',
};

export async function waitForFreshnessState(
  element: Locator,
  state: FreshnessState,
  timeout = 5_000,
): Promise<void> {
  await expect(element).toBeVisible({ timeout });
  await expect(element).toHaveAttribute(
    'aria-label',
    new RegExp(`^Data freshness: ${freshnessLabels[state]}`),
    {
      timeout,
    },
  );
  await expect(element).toContainText(
    state === 'unavailable' ? 'not available' : freshnessLabels[state],
    { timeout },
  );
}
