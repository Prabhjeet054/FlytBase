/** Opus in WebM where supported (Chrome, Firefox); AAC in MP4 for iOS Safari. */
export const VOICE_MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/aac',
] as const;

export const VOICE_MAX_MS = 30_000;
export const WAVEFORM_BARS = 48;

export function pickVoiceMime(isSupported: (mime: string) => boolean = defaultSupported): string | null {
  return VOICE_MIME_CANDIDATES.find((mime) => isSupported(mime)) ?? null;
}

function defaultSupported(mime: string): boolean {
  return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime);
}

/** Squash loudness samples into a fixed number of bars, scaled to 0–1. */
export function toWaveform(samples: readonly number[], bars = WAVEFORM_BARS): number[] {
  if (samples.length === 0) return [];
  const out: number[] = [];
  const per = samples.length / bars;
  for (let bar = 0; bar < Math.min(bars, samples.length); bar += 1) {
    const slice = samples.slice(Math.floor(bar * per), Math.max(Math.floor((bar + 1) * per), Math.floor(bar * per) + 1));
    out.push(Math.max(...slice));
  }
  const peak = Math.max(...out, 0.0001);
  return out.map((value) => Math.round(Math.min(1, value / peak) * 100) / 100);
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function truncateForField(text: string, max = 140): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: `${text.slice(0, max - 1).trimEnd()}…`, truncated: true };
}
