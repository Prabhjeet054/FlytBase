import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cameraBasis, decodeCsiVideoFrame, projectEnu } from '@lir/shared';
import { describe, expect, it } from 'vitest';
import { WebSocketServer, type RawData } from 'ws';
import { DroneSimulatorService } from '../csiClient.js';
import { DRONE_PROFILES } from '../profiles.js';
import { renderVideoFrame } from './renderFrame.js';
import { poseAbove, sceneAt } from './world.js';

const JPEG_MIME = 'image/jpeg';
const outputDir = fileURLToPath(new URL('../../test-output/', import.meta.url));

describe('synthetic site video', () => {
  it('saves one RGB and one thermal frame for a fixed camera pose', () => {
    const scene = sceneAt(0);
    const pose = poseAbove(scene.roofPerson, { altM: 80, fovHDeg: 48, fovVDeg: 32 });
    const capturedAtMs = Date.UTC(2026, 11, 2, 16, 40, 0, 250);
    const shared = {
      pose,
      timeSec: 0,
      droneName: 'M30T Alpha',
      capturedAtMs,
      frameNo: 1,
    };
    const rgb = renderVideoFrame({ ...shared, kind: 'rgb' });
    const thermal = renderVideoFrame({ ...shared, kind: 'thermal' });
    mkdirSync(outputDir, { recursive: true });
    const rgbPath = `${outputDir}rgb.jpg`;
    const thermalPath = `${outputDir}thermal.jpg`;
    writeFileSync(rgbPath, rgb.jpeg);
    writeFileSync(thermalPath, thermal.jpeg);

    for (const frame of [rgb, thermal]) {
      expect(frame.width).toBe(640);
      expect(frame.height).toBe(360);
      expect(frame.jpeg[0]).toBe(0xff);
      expect(frame.jpeg[1]).toBe(0xd8);
      expect(JPEG_MIME).toBe('image/jpeg');
      expect(frame.jpeg.byteLength).toBeGreaterThan(8_000);
    }
    expect(statSync(rgbPath).size).toBe(rgb.jpeg.byteLength);
    expect(statSync(thermalPath).size).toBe(thermal.jpeg.byteLength);

    const person = projectEnu(
      cameraBasis(pose, scene.origin),
      scene.roofPerson,
      thermal.width,
      thermal.height,
    );
    expect(person).not.toBeNull();
    const pixel = thermal.sample(person!.x, person!.y);
    const brightness = 0.2126 * pixel.r + 0.7152 * pixel.g + 0.0722 * pixel.b;
    expect(brightness).toBeGreaterThan(180);
  });

  it('renders and encodes a 640x360 frame in under 40 ms on average', () => {
    const scene = sceneAt(0);
    const request = {
      pose: poseAbove(scene.roofPerson),
      kind: 'rgb' as const,
      timeSec: 2,
      droneName: 'M30T Alpha',
      capturedAtMs: 1_700_000_000_000,
      frameNo: 1,
    };
    renderVideoFrame(request);
    const samples = 8;
    const started = performance.now();
    for (let index = 0; index < samples; index += 1) {
      const frame = renderVideoFrame({ ...request, frameNo: index + 1 });
      expect(frame.width).toBe(640);
      expect(frame.height).toBe(360);
    }
    const averageMs = (performance.now() - started) / samples;
    console.log(`640x360 render+encode average: ${averageMs.toFixed(2)} ms`);
    expect(averageMs).toBeLessThan(40);
  });

  it('builds extruded structures, roads, vehicles, fire, smoke, people, and hotspots', () => {
    const early = sceneAt(0);
    const later = sceneAt(40);
    expect(early.polys.some((poly) => poly.id.startsWith('roof:Tank'))).toBe(true);
    expect(early.polys.some((poly) => poly.id.startsWith('wall:Warehouse'))).toBe(true);
    expect(early.polys.some((poly) => poly.kind === 'road')).toBe(true);
    expect(early.polys.some((poly) => poly.kind === 'vehicle')).toBe(true);
    expect(early.polys.filter((poly) => poly.kind === 'fire')).toHaveLength(3);
    expect(early.polys.some((poly) => poly.kind === 'smoke')).toBe(true);
    expect(early.points.filter((point) => point.kind === 'person')).toHaveLength(2);
    expect(early.points.some((point) => point.kind === 'hotspot')).toBe(true);
    const earlyFire = meanRadius(
      early.polys.find((poly) => poly.id === 'fire:2')!.points,
      early.fire,
    );
    const laterFire = meanRadius(
      later.polys.find((poly) => poly.id === 'fire:2')!.points,
      later.fire,
    );
    expect(laterFire).toBeGreaterThan(earlyFire * 1.5);
    const drift = later.polys.find((poly) => poly.id === 'smoke:drift:1')!.points[0]!;
    const still = early.polys.find((poly) => poly.id === 'smoke:drift:1')!.points[0]!;
    expect(Math.hypot(drift.x - still.x, drift.y - still.y)).toBeGreaterThan(5);
  });

  it('hides the roof person in RGB smoke and shows them in thermal', () => {
    const scene = sceneAt(0);
    const request = {
      pose: poseAbove(scene.roofPerson, { altM: 70, fovHDeg: 40, fovVDeg: 28 }),
      timeSec: 0,
      droneName: 'M30T Alpha',
      capturedAtMs: Date.UTC(2026, 11, 2, 16, 30, 0, 123),
      frameNo: 4,
      width: 320,
      height: 180,
    };
    const rgb = renderVideoFrame({ ...request, kind: 'rgb' });
    const thermal = renderVideoFrame({ ...request, kind: 'thermal' });
    const rgbPixel = rgb.sample(rgb.width / 2, rgb.height / 2);
    const thermalPixel = thermal.sample(thermal.width / 2, thermal.height / 2);
    expect(
      Math.max(rgbPixel.r, rgbPixel.g, rgbPixel.b) - Math.min(rgbPixel.r, rgbPixel.g, rgbPixel.b),
    ).toBeLessThan(30);
    expect(rgbPixel.r).toBeGreaterThan(120);
    expect(thermalPixel.r).toBeGreaterThan(220);
    expect(thermalPixel.g).toBeGreaterThan(180);
  });

  it('flickers the fire and burns a changing OSD into the JPEG', () => {
    const scene = sceneAt(0);
    const base = {
      pose: poseAbove(scene.fire, { altM: 50, fovHDeg: 36, fovVDeg: 24 }),
      kind: 'rgb' as const,
      droneName: 'M3TD Bravo',
      capturedAtMs: Date.UTC(2026, 11, 2, 16, 31, 2, 45),
      width: 320,
      height: 180,
    };
    const first = renderVideoFrame({ ...base, timeSec: 0, frameNo: 1 });
    const second = renderVideoFrame({ ...base, timeSec: 0.22, frameNo: 2 });
    const hot = first.sample(first.width / 2, first.height / 2);
    const later = second.sample(second.width / 2, second.height / 2);
    expect(hot.r).toBeGreaterThan(200);
    expect(Math.abs(hot.g - later.g)).toBeGreaterThan(8);
    const osdA = first.sample(20, first.height - 8);
    const osdB = second.sample(20, second.height - 8);
    expect(osdA.r + osdA.g + osdA.b).not.toBe(osdB.r + osdB.g + osdB.b);
    expect(first.jpeg[0]).toBe(0xff);
    expect(first.jpeg[1]).toBe(0xd8);
  });

  it('uses 640x360 at quality 0.6 unless a stream overrides it', () => {
    const scene = sceneAt(0);
    const coarse = renderVideoFrame({
      pose: poseAbove(scene.fire),
      kind: 'thermal',
      timeSec: 1,
      droneName: 'Tether',
      capturedAtMs: 1_700_000_000_000,
      frameNo: 3,
      jpegQuality: 0.2,
    });
    const fine = renderVideoFrame({
      pose: poseAbove(scene.fire),
      kind: 'thermal',
      timeSec: 1,
      droneName: 'Tether',
      capturedAtMs: 1_700_000_000_000,
      frameNo: 3,
      jpegQuality: 0.95,
    });
    expect(coarse.width).toBe(640);
    expect(coarse.height).toBe(360);
    expect(fine.jpeg.byteLength).toBeGreaterThan(coarse.jpeg.byteLength);
  });

  it('freezes one stream and can stop another while telemetry continues', async () => {
    const received: Array<{ binary: boolean; type?: string; frameNo?: number; streamId?: string }> =
      [];
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, path: '/csi' });
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()));
    const address = wss.address();
    if (typeof address !== 'object' || address === null) throw new Error('no port');
    wss.on('connection', (socket) => {
      socket.on('message', (raw: RawData, isBinary: boolean) => {
        if (isBinary) {
          const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer);
          const decoded = decodeCsiVideoFrame(bytes);
          received.push({
            binary: true,
            frameNo: decoded.header.frameNo,
            streamId: decoded.header.streamId,
          });
          return;
        }
        const parsed = JSON.parse(raw.toString()) as { type?: string };
        received.push({ binary: false, type: parsed.type });
      });
    });

    const profile = DRONE_PROFILES[0]!;
    const service = new DroneSimulatorService({
      csiUrl: `ws://127.0.0.1:${address.port}/csi`,
      simApiKey: 'video-key',
      profiles: [profile],
      videoHz: 0,
      autoConnect: true,
      autoStartTimers: false,
    });
    await waitFor(() => received.some((message) => message.type === 'drone.register'));

    const now = 1_700_000_100_000;
    service.publishVideoFrames(now);
    await waitFor(() => received.filter((message) => message.binary).length === 2);

    service.freezeStream(profile.droneId, 'rgb');
    service.freezeStream(profile.droneId, 'thermal');
    const frozenAt = received.filter((message) => message.binary).length;
    service.publishVideoFrames(now + 500);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(received.filter((message) => message.binary).length).toBe(frozenAt);
    service.stepAndPublishTelemetry(0.2, now + 700);
    await waitFor(() => received.some((message) => message.type === 'drone.telemetry'));
    service.resumeStream(profile.droneId, 'thermal');
    service.publishVideoFrames(now + 1_000);
    await waitFor(() => received.filter((message) => message.binary).length === 3);
    expect(received.filter((message) => message.streamId === 'rgb')).toHaveLength(1);
    expect(received.filter((message) => message.streamId === 'thermal')).toHaveLength(2);

    service.stepAndPublishTelemetry(0.2, now + 1_200);
    await waitFor(() => received.some((message) => message.type === 'drone.telemetry'));

    service.stopStream(profile.droneId, 'thermal');
    service.resumeStream(profile.droneId, 'rgb');
    const before = received.filter((message) => message.binary).length;
    service.publishVideoFrames(now + 2_000);
    await waitFor(() => received.filter((message) => message.binary).length === before + 1);
    expect(received.filter((message) => message.streamId === 'thermal')).toHaveLength(2);

    service.startStream(profile.droneId, 'thermal');
    service.publishVideoFrames(now + 3_000);
    await waitFor(() => received.filter((message) => message.binary).length === before + 3);

    await service.close();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }, 20_000);
});

function meanRadius(
  points: Array<{ x: number; y: number }>,
  center: { x: number; y: number },
): number {
  return (
    points.reduce((sum, point) => sum + Math.hypot(point.x - center.x, point.y - center.y), 0) /
    points.length
  );
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out');
}
