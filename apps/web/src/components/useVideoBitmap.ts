import { useEffect, useRef, useState, type RefObject } from 'react';

/** Draws a JPEG data URL onto a canvas with createImageBitmap. Falls back to an img src. */
export function useVideoBitmap(data: string | undefined): {
  canvasRef: RefObject<HTMLCanvasElement>;
  imageSrc: string | null;
} {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [imageSrc, setImageSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!data) {
      setImageSrc(null);
      return;
    }
    const src = data.startsWith('data:') ? data : `data:image/jpeg;base64,${data}`;
    const canvas = canvasRef.current;
    if (!canvas || typeof createImageBitmap !== 'function') {
      setImageSrc(src);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const blob = await (await fetch(src)).blob();
        const bitmap = await createImageBitmap(blob);
        if (cancelled) {
          bitmap.close();
          return;
        }
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
        bitmap.close();
        setImageSrc(null);
      } catch {
        if (!cancelled) setImageSrc(src);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data]);

  return { canvasRef, imageSrc };
}
