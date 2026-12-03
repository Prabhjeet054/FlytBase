import type { Annotation } from '@lir/shared';

const WIDTH = 72;
const HEIGHT = 48;
const PAD = 6;

/** A tiny outline of an annotation's shape, so a feed row shows what changed at a glance. */
export function MiniMap({ annotation }: { annotation: Pick<Annotation, 'geometry' | 'category'> }) {
  const { geometry } = annotation;
  const points: [number, number][] =
    geometry.type === 'Point'
      ? [geometry.coordinates as [number, number]]
      : geometry.type === 'Polygon'
        ? (geometry.coordinates[0] as [number, number][])
        : (geometry.coordinates as [number, number][]);
  const lngs = points.map((point) => point[0]);
  const lats = points.map((point) => point[1]);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const span = Math.max(maxLng - minLng, (maxLat - minLat) * 1.5, 1e-9);
  const scale = Math.min((WIDTH - PAD * 2) / span, (HEIGHT - PAD * 2) / span);
  const project = ([lng, lat]: [number, number]) =>
    `${(WIDTH / 2 + (lng - (minLng + maxLng) / 2) * scale).toFixed(1)},${(HEIGHT / 2 - (lat - (minLat + maxLat) / 2) * scale).toFixed(1)}`;
  const hazard = annotation.category === 'hazard' || annotation.category === 'no_go';
  const colour = hazard ? '#f97066' : '#60a5fa';
  return (
    <svg
      className="feed-minimap"
      data-feed-minimap
      width={WIDTH}
      height={HEIGHT}
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      aria-hidden="true"
    >
      <rect width={WIDTH} height={HEIGHT} rx="6" fill="rgba(148,163,184,0.15)" />
      {geometry.type === 'Point' ? (
        <circle cx={WIDTH / 2} cy={HEIGHT / 2} r="5" fill={colour} />
      ) : geometry.type === 'Polygon' ? (
        <polygon
          points={points.map(project).join(' ')}
          fill={`${colour}55`}
          stroke={colour}
          strokeWidth="2"
        />
      ) : (
        <polyline
          points={points.map(project).join(' ')}
          fill="none"
          stroke={colour}
          strokeWidth="2"
        />
      )}
    </svg>
  );
}
