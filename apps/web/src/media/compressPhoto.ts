import { PHOTO_LIMITS } from '@lir/shared';

export class PhotoReadError extends Error {}

export interface CompressedPhoto {
  full: Blob;
  thumb: Blob;
  width: number;
  height: number;
}

function fit(width: number, height: number, longEdge: number) {
  const scale = Math.min(1, longEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function encode(source: CanvasImageSource, width: number, height: number, quality: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new PhotoReadError('This browser cannot prepare photos.'));
  context.drawImage(source, 0, 0, width, height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new PhotoReadError('This photo could not be prepared.'))),
      'image/jpeg',
      quality,
    ),
  );
}

/**
 * Shrink to a target size by lowering quality, then the long edge. Drawing to a
 * canvas and re-encoding drops all EXIF, including GPS; position travels in our
 * own upload metadata instead.
 */
async function shrink(
  source: CanvasImageSource,
  width: number,
  height: number,
  longEdge: number,
  targetBytes: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  let size = fit(width, height, longEdge);
  let quality = 0.82;
  let blob = await encode(source, size.width, size.height, quality);
  for (let step = 0; step < 10 && blob.size > targetBytes; step += 1) {
    if (quality > 0.45) quality -= 0.12;
    else size = fit(size.width, size.height, Math.max(size.width, size.height) * 0.8);
    blob = await encode(source, size.width, size.height, quality);
  }
  return { blob, ...size };
}

export async function compressPhoto(file: Blob): Promise<CompressedPhoto> {
  if (file.size > PHOTO_LIMITS.rawMaxBytes) {
    throw new PhotoReadError('This photo is larger than 15 MB.');
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new PhotoReadError('This file is not a photo. Choose a JPEG, PNG, WebP or HEIC image.');
  }
  try {
    const full = await shrink(bitmap, bitmap.width, bitmap.height, PHOTO_LIMITS.fullLongEdgePx, PHOTO_LIMITS.fullTargetBytes);
    const thumb = await shrink(bitmap, bitmap.width, bitmap.height, PHOTO_LIMITS.thumbLongEdgePx, PHOTO_LIMITS.thumbTargetBytes);
    return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height };
  } finally {
    bitmap.close();
  }
}
