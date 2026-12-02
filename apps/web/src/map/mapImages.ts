import type { Map as MapLibreMap } from 'maplibre-gl';
type MapLike = MapLibreMap;

/** Canvas-drawn map images: person heading arrow, disconnected slash, no-go hatch, and more. */
export function addMapImages(map: MapLike): void {
  add(map, 'person-heading', 64, 64, (context) => {
    context.fillStyle = '#f8fafc';
    context.strokeStyle = '#0b1220';
    context.lineWidth = 3;
    context.beginPath();
    context.moveTo(32, 2);
    context.lineTo(44, 22);
    context.lineTo(20, 22);
    context.closePath();
    context.fill();
    context.stroke();
  });
  add(map, 'person-slash', 48, 48, (context) => {
    context.strokeStyle = '#f8fafc';
    context.lineWidth = 5;
    context.lineCap = 'round';
    context.beginPath();
    context.moveTo(10, 38);
    context.lineTo(38, 10);
    context.stroke();
  });
  add(map, 'hatch-red', 24, 24, (context) => {
    context.fillStyle = 'rgba(239, 68, 68, 0.18)';
    context.fillRect(0, 0, 24, 24);
    context.strokeStyle = 'rgba(239, 68, 68, 0.85)';
    context.lineWidth = 3;
    context.beginPath();
    for (let offset = -24; offset <= 24; offset += 12) {
      context.moveTo(offset, 24);
      context.lineTo(offset + 24, 0);
    }
    context.stroke();
  });
  add(map, 'arrow-head', 48, 48, (context) => {
    context.fillStyle = '#f8fafc';
    context.strokeStyle = '#0b1220';
    context.lineWidth = 3;
    context.beginPath();
    context.moveTo(24, 6);
    context.lineTo(38, 38);
    context.lineTo(24, 30);
    context.lineTo(10, 38);
    context.closePath();
    context.fill();
    context.stroke();
  });
  add(map, 'camera-cone', 64, 64, (context) => {
    context.fillStyle = 'rgba(56, 189, 248, 0.85)';
    context.strokeStyle = '#0b1220';
    context.lineWidth = 3;
    context.beginPath();
    context.moveTo(32, 32);
    context.lineTo(18, 4);
    context.lineTo(46, 4);
    context.closePath();
    context.fill();
    context.stroke();
    context.fillStyle = '#0b1220';
    context.beginPath();
    context.arc(32, 36, 10, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#38bdf8';
    context.beginPath();
    context.arc(32, 36, 6, 0, Math.PI * 2);
    context.fill();
  });
}

function add(
  map: MapLike,
  name: string,
  width: number,
  height: number,
  draw: (context: CanvasRenderingContext2D) => void,
): void {
  if (map.hasImage(name) || typeof document === 'undefined') return;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return;
  draw(context);
  map.addImage(name, context.getImageData(0, 0, width, height), { pixelRatio: 2 });
}
