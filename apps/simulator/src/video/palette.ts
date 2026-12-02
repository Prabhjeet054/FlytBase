export type StreamKind = 'rgb' | 'thermal';

export function ironbow(heat: number): string {
  const t = Math.min(1, Math.max(0, heat));
  const stops: Array<[number, number, number, number]> = [
    [0, 0, 0, 0],
    [0.2, 48, 0, 110],
    [0.4, 150, 0, 70],
    [0.55, 220, 24, 0],
    [0.72, 255, 120, 0],
    [0.86, 255, 230, 40],
    [1, 255, 255, 255],
  ];
  let index = 1;
  while (index < stops.length && t > stops[index]![0]) index += 1;
  const right = stops[Math.min(index, stops.length - 1)]!;
  const left = stops[index - 1]!;
  const span = right[0] - left[0] || 1;
  const mix = (t - left[0]) / span;
  const channel = (slot: 1 | 2 | 3) => Math.round(left[slot] + (right[slot] - left[slot]) * mix);
  return `rgb(${channel(1)},${channel(2)},${channel(3)})`;
}

export function rgbFire(heat: number): string {
  const t = Math.min(1, Math.max(0, (heat - 0.7) / 0.3));
  const r = 255;
  const g = Math.round(70 + t * 150);
  const b = Math.round(t * 40);
  return `rgb(${r},${g},${b})`;
}
