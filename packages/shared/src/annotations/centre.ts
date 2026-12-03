import type { Annotation } from '../schemas/annotation.js';

/** A representative point: a point itself, or the average of a shape's corners. */
export function annotationCentre(annotation: Pick<Annotation, 'geometry'>): {
  lat: number;
  lng: number;
} {
  const geometry = annotation.geometry;
  if (geometry.type === 'Point')
    return { lng: geometry.coordinates[0], lat: geometry.coordinates[1] };
  const ring =
    geometry.type === 'Polygon' ? geometry.coordinates[0]!.slice(0, -1) : geometry.coordinates;
  return {
    lng: ring.reduce((sum, point) => sum + point[0], 0) / ring.length,
    lat: ring.reduce((sum, point) => sum + point[1], 0) / ring.length,
  };
}
