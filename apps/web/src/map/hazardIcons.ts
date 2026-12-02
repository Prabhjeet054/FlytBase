import type { Map as MapLibreMap } from 'maplibre-gl';
export function addHazardIcons(map: MapLibreMap): void {
  const icons: Array<[string, string, boolean]> = [
    ['hazard-hydrant', '#38bdf8', false],
    ['hazard-valve', '#f59e0b', false],
    ['hazard-solvent', '#c084fc', false],
    ['hazard-gate', '#4ade80', true],
  ];
  for (const [name, color, square] of icons) {
    if (map.hasImage(name)) continue;
    const image = drawIcon(color, square);
    if (image) map.addImage(name, image, { pixelRatio: 2 });
  }
}

function drawIcon(color: string, square: boolean): ImageData | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 48;
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.clearRect(0, 0, 48, 48);
  context.fillStyle = '#0b1220';
  context.beginPath();
  context.arc(24, 24, 20, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = color;
  if (square) context.fillRect(12, 12, 24, 24);
  else {
    context.beginPath();
    context.arc(24, 24, 10, 0, Math.PI * 2);
    context.fill();
  }
  return context.getImageData(0, 0, 48, 48);
}
