import type { Server } from 'socket.io';
import { z } from 'zod';

export const PRESENCE_THROTTLE_MS = 1_000;

export interface ParsedHeartbeat {
  battery?: number;
  charging?: boolean;
  networkType?: string;
  visibility?: 'visible' | 'hidden';
  downlinkMbps?: number;
  rttMs?: number;
  quality?: 'good' | 'poor' | 'bad' | 'very_bad' | 'offline';
}

export interface PresenceDelta {
  participantId: string;
  presence: 'connected' | 'disconnected';
  lastSeenAt: number;
  battery?: number;
  charging?: boolean;
  networkType?: string;
  visibility?: 'visible' | 'hidden';
}

const heartbeatSchema = z
  .object({
    battery: z.number().min(0).max(100).optional(),
    batteryPercent: z.number().int().min(0).max(100).optional(),
    charging: z.boolean().optional(),
    networkType: z.string().min(1).max(32).optional(),
    visibility: z.enum(['visible', 'hidden']).optional(),
    downlinkMbps: z.number().nonnegative().nullable().optional(),
    rttMs: z.number().nonnegative().nullable().optional(),
    quality: z.enum(['good', 'poor', 'bad', 'very_bad', 'offline']).optional(),
  })
  .passthrough();

export function parseHeartbeatPayload(payload: unknown): ParsedHeartbeat {
  const parsed = heartbeatSchema.safeParse(payload);
  if (!parsed.success) return {};

  const rawBattery = parsed.data.battery ?? parsed.data.batteryPercent;
  let battery: number | undefined;
  if (rawBattery !== undefined) {
    battery =
      rawBattery > 0 && rawBattery < 1 ? Math.round(rawBattery * 100) : Math.round(rawBattery);
  }

  return {
    ...(battery !== undefined ? { battery } : {}),
    ...(parsed.data.charging !== undefined ? { charging: parsed.data.charging } : {}),
    ...(parsed.data.networkType !== undefined ? { networkType: parsed.data.networkType } : {}),
    ...(parsed.data.visibility !== undefined ? { visibility: parsed.data.visibility } : {}),
    ...(typeof parsed.data.downlinkMbps === 'number'
      ? { downlinkMbps: parsed.data.downlinkMbps }
      : {}),
    ...(typeof parsed.data.rttMs === 'number' ? { rttMs: parsed.data.rttMs } : {}),
    ...(parsed.data.quality !== undefined ? { quality: parsed.data.quality } : {}),
  };
}

interface IncidentThrottleState {
  lastBroadcastAt: number;
  pending: Map<string, PresenceDelta>;
  latestByParticipant: Map<string, PresenceDelta>;
  timer: ReturnType<typeof setTimeout> | null;
}

export class PresenceDeltaBroadcaster {
  private readonly incidents = new Map<string, IncidentThrottleState>();

  constructor(
    private readonly io: Server,
    private readonly throttleMs: number = PRESENCE_THROTTLE_MS,
    private readonly now: () => number = () => Date.now(),
  ) {}

  getLatest(incidentId: string, participantId: string): PresenceDelta | undefined {
    return this.incidents.get(incidentId)?.latestByParticipant.get(participantId);
  }

  record(incidentId: string, delta: PresenceDelta): void {
    const currentTime = this.now();
    let state = this.incidents.get(incidentId);
    if (!state) {
      state = {
        lastBroadcastAt: 0,
        pending: new Map(),
        latestByParticipant: new Map(),
        timer: null,
      };
      this.incidents.set(incidentId, state);
    }

    const prevLatest = state.latestByParticipant.get(delta.participantId);
    state.latestByParticipant.set(
      delta.participantId,
      prevLatest ? { ...prevLatest, ...delta } : delta,
    );

    const existing = state.pending.get(delta.participantId);
    state.pending.set(delta.participantId, existing ? { ...existing, ...delta } : delta);

    const elapsed = currentTime - state.lastBroadcastAt;
    if (elapsed >= this.throttleMs && state.timer === null) {
      this.flush(incidentId);
      return;
    }

    if (state.timer === null) {
      const delay = Math.max(0, this.throttleMs - elapsed);
      state.timer = setTimeout(() => {
        const entry = this.incidents.get(incidentId);
        if (entry) entry.timer = null;
        this.flush(incidentId);
      }, delay);
    }
  }

  private flush(incidentId: string): void {
    const state = this.incidents.get(incidentId);
    if (!state || state.pending.size === 0) return;

    const deltas = Array.from(state.pending.values());
    state.pending.clear();
    state.lastBroadcastAt = this.now();
    this.io.to(`incident:${incidentId}`).emit('presence.delta', { incidentId, deltas });
  }

  close(): void {
    for (const state of this.incidents.values()) {
      if (state.timer !== null) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      state.pending.clear();
    }
    this.incidents.clear();
  }
}
