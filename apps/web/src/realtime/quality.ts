import type { ConnectionState } from './store';

export type ConnectionQuality = 'good' | 'poor' | 'bad' | 'offline';

const MAX_RTT_SAMPLES = 10;
const THROUGHPUT_WINDOW_MS = 30_000;
const MIN_THROUGHPUT_SPAN_MS = 100;
const MIN_THROUGHPUT_BYTES = 1_024;

export interface NetworkInformationLike {
  effectiveType?: string;
  downlink?: number;
  saveData?: boolean;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

export function getNavigatorConnection(): NetworkInformationLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const nav = navigator as Navigator & { connection?: NetworkInformationLike };
  return nav.connection;
}

export function estimatePayloadBytes(payload: unknown): number {
  try {
    const json = JSON.stringify(payload);
    if (!json) return 0;
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(json).byteLength;
    }
    return json.length;
  } catch {
    return 0;
  }
}

interface ByteSample {
  timestamp: number;
  bytes: number;
}

export class ConnectionQualityTracker {
  private rttSamples: number[] = [];
  private byteSamples: ByteSample[] = [];

  recordRtt(rttMs: number): void {
    if (!Number.isFinite(rttMs) || rttMs < 0) return;
    this.rttSamples.push(rttMs);
    if (this.rttSamples.length > MAX_RTT_SAMPLES) {
      this.rttSamples.shift();
    }
  }

  recordBytes(bytes: number, timestamp: number = Date.now()): void {
    if (!Number.isFinite(bytes) || bytes <= 0) return;
    this.byteSamples.push({ timestamp, bytes });
    this.pruneBytes(timestamp);
  }

  getRollingRttMs(): number | null {
    if (this.rttSamples.length === 0) return null;
    const sum = this.rttSamples.reduce((acc, value) => acc + value, 0);
    return Math.round(sum / this.rttSamples.length);
  }

  getSocketDownlinkMbps(now: number = Date.now()): number | null {
    this.pruneBytes(now);
    if (this.byteSamples.length < 2) return null;

    const first = this.byteSamples[0]!.timestamp;
    const last = this.byteSamples[this.byteSamples.length - 1]!.timestamp;
    const spanMs = last - first;
    if (spanMs < MIN_THROUGHPUT_SPAN_MS) return null;

    const totalBytes = this.byteSamples.reduce((acc, sample) => acc + sample.bytes, 0);
    if (totalBytes < MIN_THROUGHPUT_BYTES) return null;

    const bitsPerSecond = (totalBytes * 8) / (spanMs / 1_000);
    return bitsPerSecond / 1_000_000;
  }

  getEffectiveDownlinkMbps(now: number = Date.now()): number | null {
    const socketMbps = this.getSocketDownlinkMbps(now);
    const navDownlink = getNavigatorConnection()?.downlink;
    const navigatorMbps =
      typeof navDownlink === 'number' && Number.isFinite(navDownlink) && navDownlink > 0
        ? navDownlink
        : null;

    if (navigatorMbps !== null) {
      return navigatorMbps;
    }
    return socketMbps;
  }

  evaluateQuality(connectionState: ConnectionState, now: number = Date.now()): ConnectionQuality {
    if (connectionState === 'offline') return 'offline';
    if (connectionState === 'reconnecting') return 'bad';
    if (connectionState === 'connecting') return 'poor';

    const rttMs = this.getRollingRttMs();
    const downlinkMbps = this.getEffectiveDownlinkMbps(now);

    if ((rttMs !== null && rttMs >= 1_000) || (downlinkMbps !== null && downlinkMbps < 0.15)) {
      return 'bad';
    }
    if ((rttMs !== null && rttMs >= 350) || (downlinkMbps !== null && downlinkMbps < 1.0)) {
      return 'poor';
    }
    return 'good';
  }

  reset(): void {
    this.rttSamples = [];
    this.byteSamples = [];
  }

  private pruneBytes(now: number): void {
    const cutoff = now - THROUGHPUT_WINDOW_MS;
    while (this.byteSamples.length > 0 && this.byteSamples[0]!.timestamp < cutoff) {
      this.byteSamples.shift();
    }
  }
}
