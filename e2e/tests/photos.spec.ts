import { expect, test, type Page, type TestInfo } from '@playwright/test';
import exifr from 'exifr';
import sharp from 'sharp';
import { setNetwork } from '../helpers/network.js';
import {
  BUILDING_C,
  SERVER_URL,
  createScene,
  dismissCoach,
  incidentEvents,
  joinScene,
  offsetM,
} from '../helpers/scene.js';

test.describe.configure({ mode: 'parallel' });

test.beforeEach(({}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'Multi-device scene driven from Chromium.');
});

// Just south of Building C: closer to it than to any other structure.
const BEHIND_C = offsetM(BUILDING_C, -3, 0);
const CHUNK = 64 * 1024;

/** A ~4 MB phone-style JPEG with GPS tags in its EXIF. */
async function fieldPhoto(): Promise<Buffer> {
  const width = 3200;
  const height = 2400;
  const pixels = Buffer.alloc(width * height * 3);
  for (let index = 0; index < pixels.length; index += 1) pixels[index] = (Math.random() * 255) | 0;
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .blur(1.2)
    .jpeg({ quality: 96 })
    .withExif({
      IFD0: { Make: 'FieldPhone' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '37/1 23/1 59/1',
        GPSLongitudeRef: 'W',
        GPSLongitude: '121/1 54/1 0/1',
      },
    })
    .toBuffer();
}

async function openComposer(page: Page) {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await page.getByRole('button', { name: 'Share a photo' }).click();
  await expect(page.getByRole('dialog', { name: 'Share a photo' })).toBeVisible();
}

async function choosePhoto(page: Page, buffer: Buffer, name = 'IMG_0412.jpg') {
  await page.locator('[data-photo-input]').setInputFiles({ name, mimeType: 'image/jpeg', buffer });
}

/** Pretend the phone faces east: an absolute orientation with alpha 270. */
async function faceEast(page: Page) {
  await page.evaluate(() => {
    window.dispatchEvent(
      new DeviceOrientationEvent('deviceorientationabsolute', { alpha: 270, beta: 0, gamma: 0, absolute: true }),
    );
  });
  await expect(page.locator('[data-photo-heading]')).toHaveText('90°');
}

async function setup(browser: Parameters<typeof createScene>[0], title: string) {
  const scene = await createScene(browser, { title });
  const phone = await joinScene(browser, scene, {
    name: 'Fiona Firefighter',
    org: 'Fire',
    team: 'Engine 2',
    device: 'pixel-7',
    geo: BEHIND_C,
    shareLocation: true,
  });
  await expect(scene.owner.locator('.incident-map-canvas')).toHaveAttribute('data-map-ready', 'true', {
    timeout: 30_000,
  });
  await dismissCoach(scene.owner);
  return { scene, phone };
}

function photoEvents(incidentId: string) {
  return incidentEvents(incidentId)
    .filter((event) => event.type === 'media.shared')
    .map((event) => event.payload.media as Record<string, unknown>)
    .filter((media) => media.kind === 'photo');
}

test('a 4 MB photo on slow 3G: thumbnail to command within 5 s, full image later, context attached, no EXIF GPS', async ({
  browser,
}, testInfo: TestInfo) => {
  test.setTimeout(180_000);
  const { scene, phone } = await setup(browser, 'Photo slow 3G');
  try {
    const original = await fieldPhoto();
    expect(original.byteLength).toBeGreaterThan(3_000_000);
    expect(await exifr.gps(original)).toBeTruthy();

    await openComposer(phone.page);
    await choosePhoto(phone.page, original);
    await expect(phone.page.locator('.photo-preview')).toBeVisible({ timeout: 30_000 });
    await faceEast(phone.page);
    await expect(phone.page.locator('[data-photo-place]')).toContainText('Building C');
    await phone.page.locator('#photo-caption').fill('Gas cylinder venting behind the building');
    await phone.page.getByRole('button', { name: 'Gas leak' }).click();

    await setNetwork(phone.page, 'slow3g');
    const sentAt = Date.now();
    await phone.page.getByRole('button', { name: 'Send photo' }).click();
    await expect(phone.page.locator('[data-photo-progress]').first()).toHaveText(/Uploading \d+%…|Waiting/);

    const row = scene.owner.locator('[data-feed-photo]').first();
    const thumb = row.locator('img[data-media-thumb]');
    await expect(thumb).toBeVisible({ timeout: 5_000 });
    await expect
      .poll(() => thumb.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0), {
        timeout: 5_000 - Math.min(4_000, Date.now() - sentAt),
      })
      .toBe(true);
    await expect(row).toContainText('Gas cylinder venting');
    await expect(row).toContainText('near Building C');

    await expect(row).toHaveAttribute('data-photo-status', 'ready', { timeout: 90_000 });
    await expect(phone.page.locator('[data-photo-progress]').first()).toHaveText('Sent', { timeout: 30_000 });
    const [ready] = photoEvents(scene.incidentId).filter((media) => media.status === 'ready');
    expect(ready).toMatchObject({ nearestFeature: 'Building C', headingDeg: 90, caption: expect.stringContaining('Gas leak') });
    expect(ready!.lat as number).toBeCloseTo(BEHIND_C.lat, 4);
    expect(ready!.lng as number).toBeCloseTo(BEHIND_C.lng, 4);

    const fullHref = await row.locator('a[data-full-ready="true"]').getAttribute('href', { timeout: 15_000 });
    const downloaded = await scene.owner.request.get(fullHref!);
    expect(downloaded.status()).toBe(200);
    const body = await downloaded.body();
    await testInfo.attach('full.jpg', { body, contentType: 'image/jpeg' });
    const meta = await sharp(body).metadata();
    expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(1600);
    expect(await exifr.gps(body).catch(() => undefined)).toBeFalsy();
    expect(meta.exif).toBeUndefined();
  } finally {
    await scene.close();
  }
});

test('going offline mid-upload resumes from the last chunk and completes once', async ({ browser }) => {
  test.setTimeout(180_000);
  const { scene, phone } = await setup(browser, 'Photo resume');
  try {
    const fullChunks: Array<{ offset: number; status: number; chunks: number; total: number }> = [];
    phone.page.on('response', async (response) => {
      const url = new URL(response.url());
      if (response.request().method() !== 'PUT' || !url.pathname.endsWith('/full')) return;
      const body = (await response.json().catch(() => ({}))) as {
        parts?: { full: { chunks: number; total: number } };
      };
      fullChunks.push({
        offset: Number(url.searchParams.get('offset')),
        status: response.status(),
        chunks: body.parts?.full.chunks ?? -1,
        total: body.parts?.full.total ?? -1,
      });
    });

    await openComposer(phone.page);
    await choosePhoto(phone.page, await fieldPhoto());
    await expect(phone.page.locator('.photo-preview')).toBeVisible({ timeout: 30_000 });
    await setNetwork(phone.page, 'slow3g');
    await phone.page.getByRole('button', { name: 'Send photo' }).click();

    await expect.poll(() => fullChunks.filter((chunk) => chunk.status === 200).length, { timeout: 60_000 }).toBeGreaterThan(0);
    await setNetwork(phone.page, 'offline');
    await expect(phone.page.locator('[data-photo-progress]').first()).toHaveText(/Waiting for signal/, {
      timeout: 20_000,
    });
    await phone.page.waitForTimeout(3_000);
    await setNetwork(phone.page, 'slow3g');
    await expect(phone.page.locator('[data-photo-progress]').first()).toHaveText('Sent', { timeout: 120_000 });

    const accepted = fullChunks.filter((chunk) => chunk.status === 200);
    const total = accepted.at(-1)!.total;
    const expected = Math.ceil(total / CHUNK);
    // Every chunk landed exactly once, in order, and the server counted the same.
    expect(accepted.map((chunk) => chunk.offset)).toEqual(
      Array.from({ length: expected }, (_unused, index) => index * CHUNK),
    );
    expect(accepted.at(-1)!.chunks).toBe(expected);
    await expect
      .poll(() => photoEvents(scene.incidentId).filter((media) => media.status === 'ready').length)
      .toBe(1);
  } finally {
    await scene.close();
  }
});

test('a program renamed to .jpg is refused with a clear error', async ({ browser }) => {
  test.setTimeout(120_000);
  const { scene, phone } = await setup(browser, 'Photo exe');
  try {
    const exe = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]), Buffer.alloc(40_000, 7)]);
    await openComposer(phone.page);
    await choosePhoto(phone.page, exe, 'holiday.jpg');
    await expect(phone.page.locator('[data-photo-error]')).toHaveText(
      'This file is not a photo. Choose a JPEG, PNG, WebP or HEIC image.',
    );
    await expect(phone.page.getByRole('button', { name: 'Send photo' })).toHaveCount(0);

    // The server checks the bytes too, whatever the client claims.
    const headers = { authorization: `Bearer ${phone.token}` };
    const init = await fetch(`${SERVER_URL}/api/incidents/${scene.incidentId}/media/uploads`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: crypto.randomUUID(),
        rawBytes: exe.byteLength,
        fullBytes: exe.byteLength,
        thumbBytes: 1_000,
        capturedAt: Date.now(),
        lat: BEHIND_C.lat,
        lng: BEHIND_C.lng,
      }),
    });
    expect(init.status).toBe(201);
    const { uploadId } = (await init.json()) as { uploadId: string };
    const put = await fetch(
      `${SERVER_URL}/api/incidents/${scene.incidentId}/media/uploads/${uploadId}/full?offset=0`,
      {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        body: exe.subarray(0, CHUNK),
      },
    );
    expect(put.status).toBe(415);
    expect(((await put.json()) as { message: string }).message).toMatch(/not a photo/);
  } finally {
    await scene.close();
  }
});

test('marking a photo important alerts the commander', async ({ browser }) => {
  test.setTimeout(120_000);
  const { scene, phone } = await setup(browser, 'Photo important');
  try {
    const small = await sharp({
      create: { width: 1200, height: 900, channels: 3, background: '#7c2d12' },
    })
      .jpeg()
      .toBuffer();
    await openComposer(phone.page);
    await choosePhoto(phone.page, small);
    await expect(phone.page.locator('.photo-preview')).toBeVisible({ timeout: 30_000 });
    await phone.page.locator('#photo-caption').fill('Casualty trapped under debris');
    await phone.page.locator('[data-photo-important]').check();
    await phone.page.getByRole('button', { name: 'Send photo' }).click();

    const alert = scene.owner.getByRole('alertdialog');
    await expect(alert).toBeVisible({ timeout: 15_000 });
    await expect(alert).toContainText('Important photo near Building C: Casualty trapped under debris');
    await expect(scene.owner.locator('[data-feed-photo]').first()).toContainText('Important:');
    await expect
      .poll(() => incidentEvents(scene.incidentId).filter((event) => event.type === 'alert.raised').length)
      .toBe(1);
  } finally {
    await scene.close();
  }
});
