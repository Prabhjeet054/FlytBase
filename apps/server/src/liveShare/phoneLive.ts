import { decodeCsiVideoFrame, type IncidentEvent } from '@lir/shared';
import type { EventStore } from '../events/eventStore.js';
import type { FrameArchive } from '../csi/frameArchive.js';
import type { IncidentProjectionManager } from '../realtime/projections.js';
import type { VideoFramePayload } from '../realtime/scheduler.js';

/** A phone live view stops on its own after ten minutes. */
export const LIVE_SHARE_MAX_MS = 10 * 60 * 1_000;
/** Stream id used for phone cameras in frame headers and the review archive. */
export const PHONE_STREAM_ID = 'phone';
/** Phone frames are 480p JPEG at q 0.5: anything far larger is not ours. */
const MAX_FRAME_BYTES = 400 * 1024;

export interface PhoneLiveDeps {
  eventStore: EventStore;
  projections: IncidentProjectionManager;
  enqueueFrame: (incidentId: string, frame: VideoFramePayload) => void;
  archive: FrameArchive | null;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

interface ActiveShare {
  incidentId: string;
  participantId: string;
  timer: unknown;
}

export type FrameResult = { ok: true } | { ok: false; code: string };

/**
 * Phone cameras on the drone video path: frames arrive as CSI binary frames
 * whose source id is the participant, fan out through the priority scheduler
 * (so slow viewers get fewer frames, not a growing queue), and keyframes go to
 * the same review archive. Shares end after ten minutes, when the sharer leaves,
 * or when their last socket disconnects.
 */
export class PhoneLiveShares {
  private readonly active = new Map<string, ActiveShare>();
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;
  private readonly onAppended = (event: IncidentEvent) => this.observe(event);

  constructor(private readonly deps: PhoneLiveDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer =
      deps.setTimer ??
      ((callback, ms) => {
        const timer = setTimeout(callback, ms);
        timer.unref?.();
        return timer;
      });
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
    deps.eventStore.emitter.on('appended', this.onAppended);
  }

  close() {
    this.deps.eventStore.emitter.off('appended', this.onAppended);
    for (const share of this.active.values()) this.clearTimer(share.timer);
    this.active.clear();
  }

  private observe(event: IncidentEvent) {
    if (event.type === 'live_share.started') {
      const { shareId, participantId } = event.payload;
      const remaining = Math.max(0, event.occurredAt + LIVE_SHARE_MAX_MS - this.now());
      const timer = this.setTimer(() => {
        void this.stop(event.incidentId, shareId, 'time_limit');
      }, remaining);
      this.active.set(shareId, { incidentId: event.incidentId, participantId, timer });
    } else if (event.type === 'live_share.stopped') {
      const share = this.active.get(event.payload.shareId);
      if (share) this.clearTimer(share.timer);
      this.active.delete(event.payload.shareId);
    } else if (event.type === 'participant.left') {
      void this.stopForParticipant(event.incidentId, event.payload.participantId, 'left');
    }
  }

  private async stop(
    incidentId: string,
    shareId: string,
    reason: 'time_limit' | 'left' | 'disconnected',
  ) {
    const share = this.active.get(shareId);
    if (!share) return;
    this.active.delete(shareId);
    this.clearTimer(share.timer);
    const now = this.now();
    await this.deps.eventStore.append(incidentId, 'live_share.stopped', { kind: 'system', id: 'live-share' }, now, {
      shareId,
      stoppedAt: now,
      reason,
    });
  }

  async stopForParticipant(incidentId: string, participantId: string, reason: 'left' | 'disconnected') {
    const shares = [...this.active.entries()].filter(
      ([, share]) => share.incidentId === incidentId && share.participantId === participantId,
    );
    for (const [shareId] of shares) await this.stop(incidentId, shareId, reason);
  }

  activeShareFor(incidentId: string, participantId: string): string | null {
    for (const [shareId, share] of this.active) {
      if (share.incidentId === incidentId && share.participantId === participantId) return shareId;
    }
    return null;
  }

  async handleFrame(incidentId: string, participantId: string, raw: unknown): Promise<FrameResult> {
    const bytes =
      raw instanceof Uint8Array ? raw : raw instanceof ArrayBuffer ? new Uint8Array(raw) : null;
    if (!bytes || bytes.byteLength > MAX_FRAME_BYTES) return { ok: false, code: 'invalid_frame' };
    let decoded: ReturnType<typeof decodeCsiVideoFrame>;
    try {
      decoded = decodeCsiVideoFrame(bytes);
    } catch {
      return { ok: false, code: 'invalid_frame' };
    }
    const { header, payload } = decoded;
    if (header.droneId !== participantId || header.streamId !== PHONE_STREAM_ID) {
      return { ok: false, code: 'forbidden' };
    }
    const shareId = this.activeShareFor(incidentId, participantId);
    if (!shareId) return { ok: false, code: 'not_sharing' };
    const receivedAt = this.now();
    // Phone clocks drift: never let a frame claim to be from the future.
    const capturedAt = Math.min(header.capturedAt, receivedAt);
    this.deps.enqueueFrame(incidentId, {
      droneId: participantId,
      capturedAt,
      frameId: `${shareId}:${header.frameNo}`,
      data: `data:${header.mime};base64,${Buffer.from(payload).toString('base64')}`,
      width: header.width,
      height: header.height,
    });
    const state = await this.deps.projections.getOrLoad(incidentId);
    const position = state.participants[participantId]?.position;
    await this.deps.archive?.accept({
      incidentId,
      droneId: participantId,
      streamId: PHONE_STREAM_ID,
      frameNo: header.frameNo,
      jpeg: payload,
      width: header.width,
      height: header.height,
      capturedAt,
      receivedAt,
      ...(position
        ? {
            lat: position.lat,
            lng: position.lng,
            ...(position.headingDeg !== undefined ? { headingDeg: position.headingDeg } : {}),
          }
        : {}),
      actor: { kind: 'participant', id: participantId },
    });
    return { ok: true };
  }
}
