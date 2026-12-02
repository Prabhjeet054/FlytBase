import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { cameraBasis, projectEnu, type CameraPose, type ImagePoint, type Vec3 } from '@lir/shared';
import { drawOsd, osdLabel } from './osd.js';
import { ironbow, rgbFire, type StreamKind } from './palette.js';
import { sceneAt, type ScenePoint, type ScenePoly } from './world.js';

export const DEFAULT_FRAME_WIDTH = 640;
export const DEFAULT_FRAME_HEIGHT = 360;
export const DEFAULT_JPEG_QUALITY = 0.6;

export interface VideoFrameRequest {
  pose: CameraPose;
  kind: StreamKind;
  timeSec: number;
  droneName: string;
  capturedAtMs: number;
  frameNo: number;
  width?: number;
  height?: number;
  jpegQuality?: number;
}

export interface RenderedVideoFrame {
  width: number;
  height: number;
  jpeg: Uint8Array;
  sample(x: number, y: number): { r: number; g: number; b: number; a: number };
}

interface Drawable {
  depth: number;
  paint(ctx: SKRSContext2D): void;
}

export function renderVideoFrame(request: VideoFrameRequest): RenderedVideoFrame {
  const width = request.width ?? DEFAULT_FRAME_WIDTH;
  const height = request.height ?? DEFAULT_FRAME_HEIGHT;
  const quality = request.jpegQuality ?? DEFAULT_JPEG_QUALITY;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const scene = sceneAt(request.timeSec);
  const basis = cameraBasis(request.pose, scene.origin);
  const project = (point: Vec3) => projectEnu(basis, point, width, height);

  ctx.fillStyle = request.kind === 'rgb' ? '#8ea4b3' : ironbow(0.08);
  ctx.fillRect(0, 0, width, height);

  const ground = scene.polys.find((poly) => poly.kind === 'ground');
  if (ground) fillPoly(ctx, ground.points.map(project), paintColor(ground, request.kind));

  const drawables: Drawable[] = [];
  for (const poly of scene.polys) {
    if (poly.kind === 'ground') continue;
    const projected = poly.points.map(project);
    const depth = meanDepth(projected);
    if (depth === null) continue;
    drawables.push({
      depth,
      paint: (context) =>
        fillPoly(context, projected, paintColor(poly, request.kind), alphaFor(poly, request.kind)),
    });
  }
  for (const point of scene.points) {
    const center = project(point.at);
    const edge = project({ ...point.at, x: point.at.x + point.radiusM });
    if (!center || !edge) continue;
    const radius = Math.max(2, Math.hypot(edge.x - center.x, edge.y - center.y));
    drawables.push({
      depth: center.depthM,
      paint: (context) => {
        context.beginPath();
        context.fillStyle = pointColor(point, request.kind);
        context.arc(center.x, center.y, radius, 0, Math.PI * 2);
        context.fill();
      },
    });
  }
  drawables.sort((a, b) => b.depth - a.depth);
  for (const drawable of drawables) drawable.paint(ctx);

  drawOsd(
    ctx,
    width,
    height,
    osdLabel({
      droneName: request.droneName,
      streamKind: request.kind,
      capturedAtMs: request.capturedAtMs,
      frameNo: request.frameNo,
    }),
  );

  const jpegQuality = Math.round(Math.min(1, Math.max(0.05, quality)) * 100);
  const jpeg = new Uint8Array(canvas.toBuffer('image/jpeg', jpegQuality));
  return {
    width,
    height,
    jpeg,
    sample(x, y) {
      const pixel = ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      return { r: pixel[0] ?? 0, g: pixel[1] ?? 0, b: pixel[2] ?? 0, a: pixel[3] ?? 0 };
    },
  };
}

function meanDepth(points: Array<ImagePoint | null>): number | null {
  if (points.some((point) => point === null)) return null;
  const visible = points as ImagePoint[];
  return visible.reduce((sum, point) => sum + point.depthM, 0) / visible.length;
}

function fillPoly(
  ctx: SKRSContext2D,
  points: Array<ImagePoint | null>,
  color: string,
  alpha = 1,
): void {
  if (points.some((point) => point === null)) return;
  const visible = points as ImagePoint[];
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.moveTo(visible[0]!.x, visible[0]!.y);
  for (const point of visible.slice(1)) ctx.lineTo(point.x, point.y);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function paintColor(poly: ScenePoly, kind: StreamKind): string {
  if (kind === 'thermal') return ironbow(Math.min(1, Math.max(0, poly.heat)));
  if (poly.kind === 'fire') return rgbFire(poly.heat);
  if (poly.kind === 'ground') return '#7a756c';
  if (poly.kind === 'road') return '#242424';
  if (poly.kind === 'roof') return '#a3a3a3';
  if (poly.kind === 'wall') return '#5e5e5e';
  if (poly.kind === 'vehicle') return '#31425f';
  return 'rgb(176,176,176)';
}

function alphaFor(poly: ScenePoly, kind: StreamKind): number {
  if (poly.kind !== 'smoke') return 1;
  return kind === 'thermal' ? 0.05 : 0.84;
}

function pointColor(point: ScenePoint, kind: StreamKind): string {
  if (kind === 'thermal') return ironbow(point.heat);
  return point.kind === 'person' ? '#c4a574' : '#ff4422';
}
