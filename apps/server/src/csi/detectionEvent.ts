export interface StoredDetection {
  label: string;
  confidence: number;
  lat: number;
  lng: number;
  streamId: string;
  bbox?: { x: number; y: number; width: number; height: number };
}

export function detectionPayload(input: {
  label: string;
  confidence: number;
  lat: number;
  lng: number;
  streamId: string;
  bbox?: { x: number; y: number; width: number; height: number } | readonly number[];
}): StoredDetection {
  const bbox = normalizeBbox(input.bbox);
  return {
    label: input.label,
    confidence: input.confidence,
    lat: input.lat,
    lng: input.lng,
    streamId: input.streamId,
    ...(bbox ? { bbox } : {}),
  };
}

function normalizeBbox(
  bbox: { x: number; y: number; width: number; height: number } | readonly number[] | undefined,
): StoredDetection['bbox'] | undefined {
  if (!bbox) return undefined;
  if (Array.isArray(bbox)) {
    const [x, y, width, height] = bbox as readonly number[];
    if (x === undefined || y === undefined || width === undefined || height === undefined)
      return undefined;
    return { x, y, width, height };
  }
  const box = bbox as { x: number; y: number; width: number; height: number };
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}
