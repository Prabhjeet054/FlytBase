export const CLOCK_SYNC_CONNECT_SAMPLES = 5;
export const CLOCK_SYNC_INTERVAL_MS = 30_000;
export const CLOCK_SYNC_MAX_SAMPLES = 15;

export interface ClockSample {
  t0: number;
  t1: number;
  serverTime: number;
  rtt: number;
  offset: number;
}

let activeClockOffsetMs = 0;

export function getClockOffsetMs(): number {
  return activeClockOffsetMs;
}

export function setClockOffsetMs(offsetMs: number): void {
  activeClockOffsetMs = Number.isFinite(offsetMs) ? offsetMs : 0;
}

export function resetClockSync(): void {
  activeClockOffsetMs = 0;
}

export function serverNow(): number {
  return Date.now() + activeClockOffsetMs;
}

export function computeClockSample(t0: number, serverTime: number, t1: number): ClockSample {
  const rtt = Math.max(0, t1 - t0);
  const offset = serverTime + rtt / 2 - t1;
  return { t0, t1, serverTime, rtt, offset };
}

export function computeClockOffset(samples: readonly ClockSample[]): number {
  if (samples.length === 0) return 0;

  const sortedByRtt = [...samples].sort((left, right) => left.rtt - right.rtt);
  const keepCount = sortedByRtt.length <= 2 ? 1 : Math.max(3, Math.ceil(sortedByRtt.length / 2));
  const lowestOffsets = sortedByRtt
    .slice(0, keepCount)
    .map((sample) => sample.offset)
    .sort((left, right) => left - right);

  const mid = Math.floor(lowestOffsets.length / 2);
  if (lowestOffsets.length % 2 === 1) {
    return lowestOffsets[mid]!;
  }
  return (lowestOffsets[mid - 1]! + lowestOffsets[mid]!) / 2;
}

export class ClockSyncTracker {
  private samples: ClockSample[] = [];
  private offsetMs = 0;

  constructor(private readonly syncGlobalOffset = true) {}

  addSample(t0: number, serverTime: number, t1: number): { sample: ClockSample; offsetMs: number } {
    const sample = computeClockSample(t0, serverTime, t1);
    this.samples.push(sample);
    if (this.samples.length > CLOCK_SYNC_MAX_SAMPLES) {
      this.samples.shift();
    }
    this.offsetMs = computeClockOffset(this.samples);
    if (this.syncGlobalOffset) {
      setClockOffsetMs(this.offsetMs);
    }
    return { sample, offsetMs: this.offsetMs };
  }

  getOffsetMs(): number {
    return this.offsetMs;
  }

  getSamples(): readonly ClockSample[] {
    return this.samples;
  }

  reset(): void {
    this.samples = [];
    this.offsetMs = 0;
    if (this.syncGlobalOffset) {
      setClockOffsetMs(0);
    }
  }
}
