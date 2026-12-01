import type { CDPSession, Page, Route } from '@playwright/test';

export type NetworkProfile = 'good' | 'slow3g' | 'edge' | 'offline';

const profiles: Record<
  NetworkProfile,
  { offline: boolean; latency: number; downloadThroughput: number; uploadThroughput: number }
> = {
  good: {
    offline: false,
    latency: 50,
    downloadThroughput: 1_250_000,
    uploadThroughput: 1_250_000,
  },
  slow3g: {
    offline: false,
    latency: 400,
    downloadThroughput: 50_000,
    uploadThroughput: 50_000,
  },
  edge: {
    offline: false,
    latency: 800,
    downloadThroughput: 12_500,
    uploadThroughput: 12_500,
  },
  offline: {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  },
};

interface PageNetworkState {
  session: CDPSession;
  profile: NetworkProfile;
  edgeAbortHandler?: (route: Route) => Promise<void>;
}

const pageNetworkStates = new WeakMap<Page, PageNetworkState>();

export async function setNetwork(page: Page, profile: NetworkProfile): Promise<void> {
  if (page.context().browser()?.browserType().name() !== 'chromium') {
    throw new Error('Network emulation via CDP is supported only in Chromium projects');
  }

  let state = pageNetworkStates.get(page);
  if (!state) {
    const session = await page.context().newCDPSession(page);
    await session.send('Network.enable');
    state = { session, profile: 'good' };
    pageNetworkStates.set(page, state);
  }

  if (state.edgeAbortHandler) {
    await page.unroute('**/*', state.edgeAbortHandler);
    state.edgeAbortHandler = undefined;
  }

  await state.session.send('Network.emulateNetworkConditions', profiles[profile]);
  if (profile === 'edge') {
    const abortTwoPercent: (route: Route) => Promise<void> = async (route) => {
      if (Math.random() < 0.02) {
        await route.abort('failed');
      } else {
        await route.continue();
      }
    };
    state.edgeAbortHandler = abortTwoPercent;
    await page.route('**/*', abortTwoPercent);
  }
  state.profile = profile;
}

export async function goOffline(page: Page, ms: number): Promise<void> {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new RangeError('Offline duration must be a non-negative number of milliseconds');
  }

  const restoreProfile = pageNetworkStates.get(page)?.profile ?? 'good';
  await setNetwork(page, 'offline');
  try {
    await page.waitForTimeout(ms);
  } finally {
    await setNetwork(page, restoreProfile);
  }
}
