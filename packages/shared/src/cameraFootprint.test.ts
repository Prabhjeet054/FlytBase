import { describe, expect, it } from 'vitest';
import {
  cameraBasis,
  cameraFootprint,
  cameraGroundFootprint,
  fromEnu,
  groundHit,
  imagePointToGround,
  projectEnu,
  toEnu,
  type CameraPose,
} from './geo/footprint.js';
import { haversineMeters } from './geo.js';

const ORIGIN = { lat: 37.4, lng: -121.9 };
const WIDTH = 640;
const HEIGHT = 360;

function pose(patch: Partial<CameraPose> = {}): CameraPose {
  return {
    lat: ORIGIN.lat,
    lng: ORIGIN.lng,
    altM: 100,
    headingDeg: 0,
    gimbalPitchDeg: -90,
    gimbalYawDeg: 0,
    fovHDeg: 60,
    fovVDeg: 40,
    zoom: 1,
    ...patch,
  };
}

describe('camera footprint', () => {
  it('matches a nadir rectangle and places each corner on the image edge', () => {
    const view = pose();
    const footprint = cameraGroundFootprint(view, ORIGIN);
    expect(footprint).not.toBeNull();
    const halfWidth = 100 * Math.tan((30 * Math.PI) / 180);
    const halfHeight = 100 * Math.tan((20 * Math.PI) / 180);
    const enu = footprint!.map((corner) => toEnu(ORIGIN, corner));
    expect(enu[0]).toMatchObject({
      x: expect.closeTo(-halfWidth, 4),
      y: expect.closeTo(halfHeight, 4),
    });
    expect(enu[1]!.x).toBeCloseTo(halfWidth, 4);
    expect(enu[2]!.y).toBeCloseTo(-halfHeight, 4);

    const basis = cameraBasis(view, ORIGIN);
    const pixels = [
      [0, 0],
      [WIDTH, 0],
      [WIDTH, HEIGHT],
      [0, HEIGHT],
    ];
    footprint!.forEach((corner, index) => {
      const projected = projectEnu(basis, { ...toEnu(ORIGIN, corner), z: 0 }, WIDTH, HEIGHT);
      expect(projected!.x).toBeCloseTo(pixels[index]![0], 1);
      expect(projected!.y).toBeCloseTo(pixels[index]![1], 1);
    });
    const center = groundHit(basis, 0, 0);
    const mid = projectEnu(basis, center!, WIDTH, HEIGHT);
    expect(mid!.x).toBeCloseTo(WIDTH / 2, 1);
    expect(mid!.y).toBeCloseTo(HEIGHT / 2, 1);
  });

  it('draws a ~168 m nadir rectangle and a trapezoid ahead of an oblique heading', () => {
    const widthM = 2 * 100 * Math.tan((40 * Math.PI) / 180);
    const nadir = cameraFootprint(pose({ fovHDeg: 80, fovVDeg: 60, gimbalPitchDeg: -90 }), ORIGIN);
    expect(nadir).not.toBeNull();
    const nadirEnu = nadir!.map((corner) => toEnu(ORIGIN, corner));
    const xs = nadirEnu.map((point) => point.x);
    const ys = nadirEnu.map((point) => point.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(widthM, 0);
    expect(Math.abs(xs.reduce((sum, value) => sum + value, 0) / xs.length)).toBeLessThan(1);
    expect(Math.abs(ys.reduce((sum, value) => sum + value, 0) / ys.length)).toBeLessThan(1);
    expect(Math.abs(nadirEnu[0]!.x - nadirEnu[1]!.x)).toBeCloseTo(
      Math.abs(nadirEnu[3]!.x - nadirEnu[2]!.x),
      0,
    );

    const oblique = cameraFootprint(
      pose({ fovHDeg: 80, fovVDeg: 60, gimbalPitchDeg: -45, headingDeg: 0 }),
      ORIGIN,
    );
    expect(oblique).not.toBeNull();
    const ahead = oblique!.map((corner) => toEnu(ORIGIN, corner));
    expect(ahead.every((point) => point.y > 10)).toBe(true);
    const byNorth = [...ahead].sort((left, right) => left.y - right.y);
    const nearWidth = Math.abs(byNorth[1]!.x - byNorth[0]!.x);
    const farWidth = Math.abs(byNorth[3]!.x - byNorth[2]!.x);
    expect(farWidth).toBeGreaterThan(nearWidth * 1.4);
  });

  it('halves the ground footprint when zoom doubles', () => {
    const wide = cameraGroundFootprint(pose(), ORIGIN)!;
    const tight = cameraGroundFootprint(pose({ zoom: 2 }), ORIGIN)!;
    const wideSpan = toEnu(ORIGIN, wide[1]).x - toEnu(ORIGIN, wide[0]).x;
    const tightSpan = toEnu(ORIGIN, tight[1]).x - toEnu(ORIGIN, tight[0]).x;
    expect(tightSpan).toBeCloseTo(wideSpan / 2, 4);
  });

  it('keeps an oblique optical axis on the image center', () => {
    const view = pose({
      lat: 37.4004,
      lng: -121.9006,
      altM: 80,
      headingDeg: 25,
      gimbalPitchDeg: -60,
      gimbalYawDeg: 12,
      zoom: 1.4,
    });
    const basis = cameraBasis(view, ORIGIN);
    const hit = groundHit(basis, 0, 0);
    expect(hit).not.toBeNull();
    const projected = projectEnu(basis, hit!, WIDTH, HEIGHT);
    expect(projected!.x).toBeCloseTo(WIDTH / 2, 1);
    expect(projected!.y).toBeCloseTo(HEIGHT / 2, 1);
    const corners = cameraGroundFootprint(view, ORIGIN);
    expect(corners).toHaveLength(4);
    expect(fromEnu(ORIGIN, hit!.x, hit!.y).lat).toBeGreaterThan(30);
  });

  it('matches the four image corners projected to the ground within 2 m for five poses', () => {
    const poses = [
      pose(),
      pose({
        altM: 80,
        headingDeg: 40,
        gimbalPitchDeg: -70,
        gimbalYawDeg: 10,
        fovHDeg: 82,
        fovVDeg: 52,
        zoom: 1.5,
      }),
      pose({
        lat: 37.4003,
        lng: -121.9004,
        altM: 60,
        headingDeg: 180,
        gimbalPitchDeg: -55,
        gimbalYawDeg: -20,
        fovHDeg: 48,
        fovVDeg: 39,
        zoom: 2,
      }),
      pose({ altM: 120, headingDeg: 90, gimbalPitchDeg: -80, fovHDeg: 70, fovVDeg: 45 }),
      pose({
        altM: 45,
        headingDeg: 15,
        gimbalPitchDeg: -65,
        gimbalYawDeg: 25,
        fovHDeg: 84,
        fovVDeg: 54,
        zoom: 1.2,
      }),
    ];
    const imageCorners: Array<readonly [number, number]> = [
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ];
    expect(poses).toHaveLength(5);
    for (const view of poses) {
      const origin = { lat: view.lat, lng: view.lng };
      const basis = cameraBasis(view, origin);
      const footprint = cameraFootprint(view, origin);
      expect(footprint).toHaveLength(4);
      imageCorners.forEach(([ndcX, ndcY], index) => {
        const hit = groundHit(basis, ndcX, ndcY);
        expect(hit).not.toBeNull();
        const corner = fromEnu(origin, hit!.x, hit!.y);
        expect(haversineMeters(corner, footprint![index]!)).toBeLessThan(2);
      });
    }
  });

  it('puts the image centre within 2 m of the footprint centre', () => {
    for (const view of [
      pose({ altM: 100, gimbalPitchDeg: -90, fovHDeg: 80, fovVDeg: 60 }),
      pose({ altM: 60, gimbalPitchDeg: -90, fovHDeg: 82, fovVDeg: 52 }),
    ]) {
      const footprint = cameraFootprint(view);
      expect(footprint).toHaveLength(4);
      const centre = {
        lat: footprint!.reduce((sum, corner) => sum + corner.lat, 0) / footprint!.length,
        lng: footprint!.reduce((sum, corner) => sum + corner.lng, 0) / footprint!.length,
      };
      const projected = imagePointToGround(view, 0.5, 0.5);
      expect(projected).not.toBeNull();
      expect(haversineMeters(projected!, centre)).toBeLessThan(2);
    }
  });

  it('inverse-projects the image centre onto the ground under a nadir camera', () => {
    const view = pose({ altM: 100, gimbalPitchDeg: -90 });
    const centre = imagePointToGround(view, 0.5, 0.5);
    expect(centre).not.toBeNull();
    expect(haversineMeters(centre!, ORIGIN)).toBeLessThan(1);
    const oblique = pose({
      altM: 100,
      gimbalPitchDeg: -45,
      headingDeg: 0,
      fovHDeg: 80,
      fovVDeg: 60,
    });
    const ahead = imagePointToGround(oblique, 0.5, 0.5);
    expect(ahead).not.toBeNull();
    const enu = toEnu(ORIGIN, ahead!);
    expect(enu.y).toBeGreaterThan(20);
    expect(Math.abs(enu.x)).toBeLessThan(5);
  });
});
