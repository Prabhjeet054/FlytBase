import type { SKRSContext2D } from '@napi-rs/canvas';

/** 5×7 glyphs, bit 4 is the leftmost pixel. */
const GLYPHS: Record<string, number[]> = {
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '#': [10, 31, 10, 31, 10, 0, 0],
  '-': [0, 0, 0, 31, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 12, 12],
  ':': [0, 12, 12, 0, 12, 12, 0],
  '0': [14, 17, 19, 21, 25, 17, 14],
  '1': [4, 12, 4, 4, 4, 4, 14],
  '2': [14, 17, 1, 6, 8, 16, 31],
  '3': [14, 17, 1, 6, 1, 17, 14],
  '4': [2, 6, 10, 18, 31, 2, 2],
  '5': [31, 16, 30, 1, 1, 17, 14],
  '6': [6, 8, 16, 30, 17, 17, 14],
  '7': [31, 1, 2, 4, 8, 8, 8],
  '8': [14, 17, 17, 14, 17, 17, 14],
  '9': [14, 17, 17, 15, 1, 2, 12],
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [14, 17, 16, 16, 16, 17, 14],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [14, 17, 16, 23, 17, 17, 14],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [14, 4, 4, 4, 4, 4, 14],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 21, 19, 17, 17, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [14, 17, 16, 14, 1, 17, 14],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
};

export function drawOsd(ctx: SKRSContext2D, width: number, height: number, text: string): void {
  const scale = 2;
  const bar = 20;
  ctx.fillStyle = 'rgba(0,0,0,0.78)';
  ctx.fillRect(0, height - bar, width, bar);
  ctx.fillStyle = '#ffffff';
  let cursor = 6;
  const top = height - bar + 3;
  for (const char of text.toUpperCase()) {
    const rows = GLYPHS[char] ?? GLYPHS[' '];
    for (let row = 0; row < 7; row += 1) {
      const bits = rows?.[row] ?? 0;
      for (let col = 0; col < 5; col += 1) {
        if ((bits & (1 << (4 - col))) === 0) continue;
        ctx.fillRect(cursor + col * scale, top + row * scale, scale, scale);
      }
    }
    cursor += 6 * scale;
    if (cursor > width - 8) break;
  }
}

export function osdLabel(input: {
  droneName: string;
  streamKind: string;
  capturedAtMs: number;
  frameNo: number;
}): string {
  return `#${input.frameNo}  ${input.droneName}  ${input.streamKind}  ${new Date(input.capturedAtMs).toISOString()}`;
}
