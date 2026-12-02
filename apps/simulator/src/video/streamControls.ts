export interface StreamEncodeSettings {
  width: number;
  height: number;
  jpegQuality: number;
}

export const DEFAULT_STREAM_ENCODE: StreamEncodeSettings = {
  width: 640,
  height: 360,
  jpegQuality: 0.6,
};

function key(droneId: string, streamId: string): string {
  return `${droneId}\n${streamId}`;
}

/** Freeze holds the stream (no new frames). Stop keeps it off until start. */
export class StreamControls {
  private readonly frozen = new Set<string>();
  private readonly stopped = new Set<string>();
  private readonly encode = new Map<string, StreamEncodeSettings>();

  freeze(droneId: string, streamId: string): void {
    this.frozen.add(key(droneId, streamId));
  }

  resume(droneId: string, streamId: string): void {
    this.frozen.delete(key(droneId, streamId));
  }

  stop(droneId: string, streamId: string): void {
    this.stopped.add(key(droneId, streamId));
  }

  start(droneId: string, streamId: string): void {
    this.stopped.delete(key(droneId, streamId));
  }

  allows(droneId: string, streamId: string): boolean {
    const id = key(droneId, streamId);
    return !this.frozen.has(id) && !this.stopped.has(id);
  }

  isFrozen(droneId: string, streamId: string): boolean {
    return this.frozen.has(key(droneId, streamId));
  }

  isStopped(droneId: string, streamId: string): boolean {
    return this.stopped.has(key(droneId, streamId));
  }

  setEncode(droneId: string, streamId: string, patch: Partial<StreamEncodeSettings>): void {
    const id = key(droneId, streamId);
    const previous = this.encode.get(id) ?? { ...DEFAULT_STREAM_ENCODE };
    this.encode.set(id, { ...previous, ...patch });
  }

  encodeFor(droneId: string, streamId: string): StreamEncodeSettings {
    return this.encode.get(key(droneId, streamId)) ?? { ...DEFAULT_STREAM_ENCODE };
  }
}
