import { devices, expect, test, type Page } from '@playwright/test';

test('pixel-7 shows Tank 3 and Building C, and a long-press opens the map menu', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'pixel-7', 'Site label screenshot runs on Pixel 7');
  test.setTimeout(120_000);

  const operatorContext = await browser.newContext({ ...devices['Desktop Chrome'] });
  const operator = await operatorContext.newPage();
  try {
    const { inviteUrl } = await createSiteIncident(operator, 'Map labels');
    await joinIncident(page, inviteUrl);
    await dismissMapPrompts(page);
    await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
      timeout: 30_000,
    });
    await expect.poll(() => sourceHasLabel(page, 'Tank 3'), { timeout: 20_000 }).toBe(true);
    await frameSiteLabels(page);
    await expect
      .poll(() => renderedSiteLabels(page), { timeout: 20_000 })
      .toEqual(expect.arrayContaining(['Tank 3', 'Building C']));

    await expect(page.locator('.map-canvas')).toHaveScreenshot('site-labels-pixel-7.png', {
      animations: 'disabled',
      maxDiffPixelRatio: 0.03,
    });

    await page.getByRole('button', { name: 'Layers', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Site' }).click();
    await expect.poll(() => renderedSiteLabels(page)).toEqual([]);
    await expect.poll(() => siteLayerVisibility(page)).toBe('none');

    await page.getByRole('checkbox', { name: 'Site' }).click();
    await expect
      .poll(() => renderedSiteLabels(page), { timeout: 10_000 })
      .toEqual(expect.arrayContaining(['Tank 3', 'Building C']));
    await page.getByRole('button', { name: 'Layers', exact: true }).click();

    await longPressMap(page);
    await expect(page.getByRole('menuitem', { name: 'Mark this place' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'I am here' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Ask drone to look here' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Share this point' })).toBeVisible();
  } finally {
    await operatorContext.close();
  }
});

test('offline reload still paints prefetched tiles around the incident', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'desktop-chrome',
    'Offline tile check runs on desktop Chrome',
  );
  test.setTimeout(180_000);

  const operatorContext = await browser.newContext({ ...devices['Desktop Chrome'] });
  const operator = await operatorContext.newPage();
  try {
    const { inviteUrl } = await createSiteIncident(operator, 'Offline tiles');
    await joinIncident(page, inviteUrl);
    await dismissMapPrompts(page);
    await expect(page.locator('.incident-map')).toHaveAttribute('data-tile-prefetch', 'running', {
      timeout: 20_000,
    });
    await page.waitForFunction(
      async () => {
        const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
        const center = canvas?.map?.getCenter?.();
        if (!center) return false;
        const zoom = 16;
        const x = Math.floor(((center.lng + 180) / 360) * 2 ** zoom);
        const lat = (center.lat * Math.PI) / 180;
        const y = Math.floor(
          ((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2) * 2 ** zoom,
        );
        const cache = await caches.open('map-tiles');
        const keys = await cache.keys();
        const ready = await Promise.all(
          [-1, 0, 1].flatMap((dx) =>
            [-1, 0, 1].map(async (dy) => {
              const request = keys.find((candidate) =>
                candidate.url.includes(`/16/${x + dx}/${y + dy}.pbf`),
              );
              if (!request) return false;
              const response = await cache.match(request, { ignoreVary: true });
              const size = response ? (await response.arrayBuffer()).byteLength : 0;
              return size > 1_000;
            }),
          ),
        );
        return ready.every(Boolean);
      },
      null,
      { timeout: 60_000 },
    );

    await ensureServiceWorker(page);
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
      timeout: 20_000,
    });
    await page.waitForFunction(
      () => {
        const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
        return canvas?.map?.areTilesLoaded?.() === true;
      },
      null,
      { timeout: 20_000 },
    );
    const tileInfo = await page.evaluate(async () => {
      const names = await caches.keys();
      const cache = await caches.open('map-tiles');
      const keys = await cache.keys();
      return {
        names,
        count: keys.length,
        sample: keys.slice(0, 5).map((request) => request.url),
      };
    });
    const sample = await sampleMapPixels(page);
    expect(sample.distinct, JSON.stringify(tileInfo)).toBeGreaterThanOrEqual(3);
    expect(sample.painted).toBe(true);
  } finally {
    await page
      .context()
      .setOffline(false)
      .catch(() => undefined);
    await operatorContext.close();
  }
});

test('frame time stays under 25ms with 50 people moving for 30s', async ({
  page,
  browser,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'desktop-chrome',
    'Map frame-time check runs on desktop Chrome',
  );
  test.setTimeout(120_000);

  const operatorContext = await browser.newContext({ ...devices['Desktop Chrome'] });
  const operator = await operatorContext.newPage();
  try {
    const { inviteUrl } = await createSiteIncident(operator, 'Map frame time');
    await joinIncident(page, inviteUrl);
    await dismissMapPrompts(page);
    await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
      timeout: 30_000,
    });

    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    try {
      await page.evaluate((people) => {
        window.dispatchEvent(new CustomEvent('lir-map-participants', { detail: people }));
      }, movingParticipants(0));
      await page.waitForFunction(() => {
        const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
        const count =
          canvas?.map?.queryRenderedFeatures({ layers: ['people-circles'] }).length ?? 0;
        return count >= 50;
      });

      const result = await page.evaluate(async () => {
        const moving = (step: number) =>
          Array.from({ length: 50 }, (_, index) => {
            const angle = step / 4 + index;
            return {
              id: `fake-${index}`,
              displayName: `P${index}`,
              lat: 37.4 + Math.sin(angle) * 0.00035,
              lng: -121.9 + Math.cos(angle) * 0.00045,
              source: 'gps' as const,
              capturedAt: Date.now(),
              receivedAt: Date.now(),
              sourceConnected: true,
              isLastKnown: false,
            };
          });
        const samples: number[] = [];
        let last = performance.now();
        const started = last;
        let step = 0;
        const timer = window.setInterval(() => {
          step += 1;
          window.dispatchEvent(new CustomEvent('lir-map-participants', { detail: moving(step) }));
        }, 1_000);
        await new Promise<void>((resolve) => {
          const tick = (now: number) => {
            samples.push(now - last);
            last = now;
            if (now - started < 30_000) requestAnimationFrame(tick);
            else resolve();
          };
          requestAnimationFrame(tick);
        });
        window.clearInterval(timer);
        const average = samples.reduce((sum, sample) => sum + sample, 0) / samples.length;
        return { average, frames: samples.length };
      });

      expect(result.frames).toBeGreaterThan(30);
      expect(result.average).toBeLessThan(25);
    } finally {
      await client.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    }
  } finally {
    await operatorContext.close();
  }
});

async function createSiteIncident(
  page: Page,
  title: string,
): Promise<{ incidentId: string; inviteUrl: string }> {
  await page.goto('/ops');
  await page
    .getByLabel('Operator passcode')
    .fill(process.env.E2E_OPERATOR_PASSCODE ?? 'e2e-operator-passcode');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Operator console' }).waitFor();
  await page.getByRole('button', { name: 'Start incident' }).first().click();
  await page.getByLabel('Incident title').fill(title);
  await page.getByLabel(/Reference site/).selectOption('chemical-site');
  await page
    .locator('.incident-create-card')
    .getByRole('button', { name: 'Start incident' })
    .click();
  await page.waitForURL(/\/ops\/incidents\/[^/]+$/);
  const incidentId = new URL(page.url()).pathname.split('/').at(-1);
  if (!incidentId) throw new Error('Incident id missing from the operator URL');

  await page.getByRole('button', { name: /^Invite( people)?$/ }).click();
  await page.locator('#invite-label').fill('Field');
  await page.getByRole('button', { name: 'Create invite link' }).click();
  const published = await page.locator('#invite-url').inputValue();
  const token = new URL(published).pathname.split('/').pop();
  const inviteUrl = new URL(
    `/j/${token}`,
    process.env.BASE_URL ?? 'http://127.0.0.1:4173',
  ).toString();
  await page.getByRole('button', { name: 'Close invites' }).click();
  return { incidentId, inviteUrl };
}

async function joinIncident(page: Page, inviteUrl: string): Promise<void> {
  await page.goto(inviteUrl);
  await page.getByLabel('Your name').fill('Field Responder');
  await page.getByRole('button', { name: 'Join incident' }).click();
  await page.waitForURL(/\/i\/[^/]+$/);
}

async function dismissMapPrompts(page: Page): Promise<void> {
  const coach = page.getByRole('dialog', { name: 'Quick map guide' });
  await coach.waitFor({ timeout: 15_000 });
  await coach.getByRole('button', { name: 'Skip' }).click();
  const later = page.getByRole('button', { name: 'Not now' });
  await later.waitFor({ timeout: 10_000 });
  await later.click();
}

async function sourceHasLabel(page: Page, label: string): Promise<boolean> {
  return page.evaluate((name) => {
    const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
    const features = canvas?.map?.querySourceFeatures?.('site-labels') ?? [];
    return features.some((feature) => feature.properties?.label === name);
  }, label);
}

async function frameSiteLabels(page: Page): Promise<void> {
  await page.evaluate(() => {
    const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
    const map = canvas?.map;
    if (!map?.querySourceFeatures || !map.easeTo) return;
    const features = map.querySourceFeatures('site-labels');
    const coordinate = (label: string): [number, number] | null => {
      const feature = features.find((item) => item.properties?.label === label);
      const position = feature?.geometry?.coordinates;
      if (!position || position.length < 2) return null;
      return [position[0] ?? 0, position[1] ?? 0];
    };
    const tank = coordinate('Tank 3');
    const building = coordinate('Building C');
    if (!tank || !building) return;
    map.easeTo({
      center: [(tank[0] + building[0]) / 2, (tank[1] + building[1]) / 2],
      zoom: 18,
      duration: 0,
    });
  });
}

async function renderedSiteLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
    const map = canvas?.map;
    if (!map) return [];
    const labels = map
      .queryRenderedFeatures({ layers: ['site-labels'] })
      .map((feature) => String(feature.properties?.label ?? ''))
      .filter((label) => label.length > 0);
    return [...new Set(labels)];
  });
}

async function siteLayerVisibility(page: Page): Promise<string | undefined> {
  return page.evaluate(() => {
    const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
    return canvas?.map?.getLayoutProperty('site-fill', 'visibility') as string | undefined;
  });
}

async function longPressMap(page: Page): Promise<void> {
  const box = await page.locator('.maplibregl-canvas').boundingBox();
  if (!box) throw new Error('Map canvas has no box');
  const x = box.x + box.width * 0.72;
  const y = box.y + box.height * 0.42;
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y, id: 1 }],
  });
  await page.waitForTimeout(800);
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

async function ensureServiceWorker(page: Page): Promise<void> {
  await page.waitForFunction(() => 'serviceWorker' in navigator);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const controlling = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
  if (controlling) return;
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, {
    timeout: 20_000,
  });
  await expect(page.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
}

async function sampleMapPixels(page: Page): Promise<{ distinct: number; painted: boolean }> {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        const canvas = document.querySelector('.incident-map-canvas') as MapCanvas | null;
        const map = canvas?.map;
        if (!map) {
          resolve({ distinct: 0, painted: false });
          return;
        }
        const read = () => {
          const gl = map.painter.context.gl;
          const width = gl.drawingBufferWidth;
          const height = gl.drawingBufferHeight;
          const colors: number[][] = [];
          for (const xFactor of [0.18, 0.4, 0.62, 0.84]) {
            for (const yFactor of [0.2, 0.4, 0.7, 0.86]) {
              const pixel = new Uint8Array(4);
              gl.readPixels(
                Math.floor(width * xFactor),
                Math.floor(height * yFactor),
                1,
                1,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                pixel,
              );
              colors.push([pixel[0] ?? 0, pixel[1] ?? 0, pixel[2] ?? 0, pixel[3] ?? 0]);
            }
          }
          const keys = new Set(
            colors.map((color) =>
              color
                .slice(0, 3)
                .map((channel) => Math.round(channel / 12))
                .join(','),
            ),
          );
          const painted = colors.every((color) => (color[3] ?? 0) > 0);
          resolve({ distinct: keys.size, painted });
        };
        map.once('render', read);
        map.triggerRepaint();
      }),
  );
}

function movingParticipants(step: number) {
  return Array.from({ length: 50 }, (_, index) => {
    const angle = step / 4 + index;
    return {
      id: `fake-${index}`,
      displayName: `P${index}`,
      lat: 37.4 + Math.sin(angle) * 0.00035,
      lng: -121.9 + Math.cos(angle) * 0.00045,
      source: 'gps' as const,
      capturedAt: Date.now(),
      receivedAt: Date.now(),
      sourceConnected: true,
      isLastKnown: false,
    };
  });
}

interface MapCanvas extends HTMLElement {
  map?: {
    queryRenderedFeatures: (options: {
      layers: string[];
    }) => Array<{ properties?: { label?: string } }>;
    querySourceFeatures: (source: string) => Array<{
      properties?: { label?: string };
      geometry?: { coordinates?: number[] };
    }>;
    getLayoutProperty: (layer: string, name: string) => unknown;
    getZoom?: () => number;
    getCenter?: () => { lng: number; lat: number };
    areTilesLoaded?: () => boolean;
    easeTo?: (options: { center: [number, number]; zoom: number; duration: number }) => void;
    painter: { context: { gl: WebGLRenderingContext } };
    once: (event: string, listener: () => void) => void;
    triggerRepaint: () => void;
  };
}
