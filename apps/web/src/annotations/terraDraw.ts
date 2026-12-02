import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  TerraDraw,
  TerraDrawCircleMode,
  TerraDrawLineStringMode,
  TerraDrawPointMode,
  TerraDrawPolygonMode,
} from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import type { DrawResult, DrawSession, DrawTool } from './drawTypes';

const TERRA_MODE: Record<Exclude<DrawTool, 'feature'>, string> = {
  point: 'point',
  line: 'linestring',
  polygon: 'polygon',
  circle: 'circle',
};

type Position = [number, number];

interface SnapshotFeature {
  id?: string | number;
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, unknown>;
}

function haversine(a: Position, b: Position): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/** Turn a finished Terra Draw feature into the geometry the annotation log stores. */
export function drawResultFromFeature(tool: DrawTool, feature: SnapshotFeature): DrawResult | null {
  const { geometry, properties } = feature;
  if (tool === 'point' && geometry.type === 'Point') {
    return { kind: 'point', geometry: { type: 'Point', coordinates: geometry.coordinates as Position } };
  }
  if (tool === 'line' && geometry.type === 'LineString') {
    return {
      kind: 'line',
      geometry: { type: 'LineString', coordinates: geometry.coordinates as Position[] },
    };
  }
  if (geometry.type !== 'Polygon') return null;
  const ring = (geometry.coordinates as Position[][])[0] ?? [];
  if (tool === 'polygon') {
    return { kind: 'polygon', geometry: { type: 'Polygon', coordinates: [ring] } };
  }
  if (tool === 'circle') {
    // Terra Draw circles are polygons; the log keeps a centre and radius.
    const vertices = ring.slice(0, -1);
    const centre: Position = [
      vertices.reduce((sum, point) => sum + point[0], 0) / Math.max(1, vertices.length),
      vertices.reduce((sum, point) => sum + point[1], 0) / Math.max(1, vertices.length),
    ];
    const radiusKm = Number(properties.radiusKilometers);
    const radiusM = Number.isFinite(radiusKm) && radiusKm > 0
      ? radiusKm * 1_000
      : vertices.reduce((sum, point) => sum + haversine(centre, point), 0) / Math.max(1, vertices.length);
    return {
      kind: 'circle',
      geometry: { type: 'Point', coordinates: centre },
      radiusM: Math.round(radiusM * 10) / 10,
    };
  }
  return null;
}

/**
 * One Terra Draw instance per map. Each `start` call draws one shape and resolves
 * with it, so the composer decides what happens next (label, category, submit).
 */
export class AnnotationDrawer {
  private draw: TerraDraw | null = null;
  private pending: { resolve: (result: DrawResult | null) => void; tool: DrawTool } | null = null;

  constructor(private readonly map: MapLibreMap) {}

  private ensure(): TerraDraw {
    if (this.draw) return this.draw;
    const draw = new TerraDraw({
      adapter: new TerraDrawMapLibreGLAdapter({ map: this.map }),
      modes: [
        new TerraDrawPointMode(),
        new TerraDrawLineStringMode(),
        new TerraDrawPolygonMode(),
        new TerraDrawCircleMode(),
      ],
    });
    draw.start();
    draw.on('finish', (id) => {
      const pending = this.pending;
      if (!pending) return;
      const feature = draw.getSnapshot().find((item) => item.id === id) as SnapshotFeature | undefined;
      const result = feature ? drawResultFromFeature(pending.tool, feature) : null;
      this.finish(result);
    });
    this.draw = draw;
    return draw;
  }

  start(tool: Exclude<DrawTool, 'feature'>): DrawSession {
    this.finish(null);
    const draw = this.ensure();
    draw.clear();
    draw.setMode(TERRA_MODE[tool]);
    const result = new Promise<DrawResult | null>((resolve) => {
      this.pending = { resolve, tool };
    });
    return { result, cancel: () => this.finish(null) };
  }

  private finish(result: DrawResult | null): void {
    const pending = this.pending;
    this.pending = null;
    if (this.draw) {
      this.draw.clear();
      this.draw.setMode('static');
    }
    pending?.resolve(result);
  }

  destroy(): void {
    this.finish(null);
    this.draw?.stop();
    this.draw = null;
  }
}
