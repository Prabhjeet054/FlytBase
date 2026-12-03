import { describe, expect, it } from 'vitest';
import { formatDuration, pickVoiceMime, toWaveform, truncateForField } from './voice';

describe('voice notes', () => {
  it('prefers Opus/WebM and falls back to AAC/MP4 (iOS Safari)', () => {
    expect(pickVoiceMime((mime) => mime.startsWith('audio/webm'))).toBe('audio/webm;codecs=opus');
    expect(pickVoiceMime((mime) => mime === 'audio/mp4')).toBe('audio/mp4');
    expect(pickVoiceMime(() => false)).toBeNull();
  });

  it('makes a normalised waveform and a readable duration', () => {
    const bars = toWaveform([0, 0.1, 0.2, 0.4, 0.2, 0.1], 3);
    expect(bars).toHaveLength(3);
    expect(Math.max(...bars)).toBe(1);
    expect(formatDuration(3_040)).toBe('0:03');
    expect(formatDuration(29_600)).toBe('0:30');
  });

  it('truncates long field messages at 140 characters', () => {
    const long = 'x'.repeat(200);
    expect(truncateForField(long).text).toHaveLength(140);
    expect(truncateForField(long).truncated).toBe(true);
    expect(truncateForField('short')).toEqual({ text: 'short', truncated: false });
  });
});
