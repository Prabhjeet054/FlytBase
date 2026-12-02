import { randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import type { BotSpec, LatLngPoint } from './types.js';

export function parseInviteUrl(inviteUrl: string): { origin: string; token: string } {
  const url = new URL(inviteUrl);
  const parts = url.pathname.split('/').filter((part) => part.length > 0);
  const token = parts[0] === 'j' ? parts[1] : parts[parts.length - 1];
  if (!token) throw new Error('Invite URL must look like https://host/j/<token>');
  return { origin: url.origin, token };
}

export function botHeartbeats(bot: BotSpec, atMs: number): boolean {
  if (atMs < bot.joinAtMs) return false;
  if (bot.phoneDiesAtMs !== undefined && atMs >= bot.phoneDiesAtMs) return false;
  return true;
}

export function botPosition(bot: BotSpec, atMs: number): LatLngPoint | null {
  if (atMs < bot.joinAtMs || bot.path.length === 0) return null;
  if (bot.enterNoGoAtMs !== undefined && bot.noGo && atMs >= bot.enterNoGoAtMs) return bot.noGo;
  let movingMs = atMs - bot.joinAtMs;
  if (bot.stopAtMs !== undefined && bot.stopForMs !== undefined && atMs >= bot.stopAtMs) {
    if (atMs < bot.stopAtMs + bot.stopForMs) {
      movingMs = bot.stopAtMs - bot.joinAtMs;
    } else {
      movingMs -= bot.stopForMs;
    }
  }
  return pointAlong(bot.path, (bot.speedMps * Math.max(0, movingMs)) / 1000);
}

export function botWillAck(bot: BotSpec): boolean {
  return bot.ack !== 'never';
}

export function botAckDelayMs(bot: BotSpec, random01: number): number {
  const range = bot.ackDelayMs ?? { min: 1_000, max: 15_000 };
  const span = Math.max(0, range.max - range.min);
  return Math.round(range.min + Math.min(1, Math.max(0, random01)) * span);
}

export class ParticipantBot {
  private socket: Socket | null = null;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private walk: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private wallStart = 0;
  private scenarioStart = 0;

  constructor(
    private readonly bot: BotSpec,
    private readonly inviteUrl: string,
    private readonly speed: number,
  ) {}

  async start(scenarioAtMs: number): Promise<void> {
    this.wallStart = Date.now();
    this.scenarioStart = scenarioAtMs;
    const { origin, token } = parseInviteUrl(this.inviteUrl);
    const response = await fetch(`${origin}/api/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        token,
        displayName: this.bot.name,
        organization: this.bot.organization,
        role: 'field',
        deviceKind: 'phone',
      }),
    });
    if (!response.ok) {
      throw new Error(`${this.bot.id} join failed (${response.status})`);
    }
    const body = (await response.json()) as { sessionToken: string };
    this.socket = io(origin, { auth: { sessionToken: body.sessionToken } });
    this.socket.on('connect', () => {
      this.socket?.emit('hello', {});
    });
    this.socket.on('connect_error', () => undefined);
    this.socket.on('incident-event', (event: unknown) => {
      this.onIncidentEvent(event);
    });
    this.heartbeat = setInterval(() => this.beat(), 5_000);
    this.walk = setInterval(() => this.step(this.scenarioNow()), 1_000);
    this.beat();
  }

  private scenarioNow(): number {
    return this.scenarioStart + (Date.now() - this.wallStart) * this.speed;
  }

  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.walk) clearInterval(this.walk);
    this.heartbeat = null;
    this.walk = null;
    this.socket?.disconnect();
    this.socket = null;
  }

  private beat(): void {
    if (this.stopped || !this.socket?.connected) return;
    this.socket.emit('heartbeat', { battery: 78, visibility: 'visible', quality: 'good' });
  }

  private step(scenarioMs: number): void {
    if (!botHeartbeats(this.bot, scenarioMs)) {
      this.stopped = true;
      if (this.heartbeat) clearInterval(this.heartbeat);
      this.heartbeat = null;
      return;
    }
    const position = botPosition(this.bot, scenarioMs);
    if (!position || !this.socket?.connected) return;
    this.socket.emit('command', {
      clientId: randomUUID(),
      type: 'position.sample',
      occurredAt: Date.now(),
      payload: {
        lat: position.lat,
        lng: position.lng,
        accuracyM: 6,
        speedMps: this.bot.speedMps,
        source: 'gps',
        capturedAt: Date.now(),
      },
    });
  }

  private onIncidentEvent(event: unknown): void {
    if (!botWillAck(this.bot)) return;
    if (!isUrgentMessage(event)) return;
    const messageId = event.payload.id;
    const delay = botAckDelayMs(this.bot, Math.random()) / Math.max(0.001, this.speed);
    setTimeout(() => {
      if (!this.socket?.connected || this.stopped) return;
      this.socket.emit('command', {
        clientId: randomUUID(),
        type: 'receipt.update',
        occurredAt: Date.now(),
        payload: { messageId, ackedAt: Date.now() },
      });
    }, delay);
  }
}

function isUrgentMessage(
  event: unknown,
): event is {
  type: 'message.sent';
  payload: { id: string; priority: string; requiresAck: boolean };
} {
  if (typeof event !== 'object' || event === null) return false;
  const record = event as {
    type?: string;
    payload?: { id?: string; priority?: string; requiresAck?: boolean };
  };
  return (
    record.type === 'message.sent' &&
    record.payload?.priority === 'urgent' &&
    record.payload.requiresAck === true &&
    typeof record.payload.id === 'string'
  );
}

function pointAlong(path: LatLngPoint[], distanceM: number): LatLngPoint {
  if (path.length === 1) return path[0]!;
  const segments: Array<{ from: LatLngPoint; to: LatLngPoint; length: number }> = [];
  let total = 0;
  for (let index = 0; index < path.length - 1; index += 1) {
    const from = path[index]!;
    const to = path[index + 1]!;
    const length = Math.max(1, haversine(from, to));
    segments.push({ from, to, length });
    total += length;
  }
  let remaining = distanceM % total;
  for (const segment of segments) {
    if (remaining <= segment.length) {
      const t = remaining / segment.length;
      return {
        lat: segment.from.lat + (segment.to.lat - segment.from.lat) * t,
        lng: segment.from.lng + (segment.to.lng - segment.from.lng) * t,
      };
    }
    remaining -= segment.length;
  }
  return path[path.length - 1]!;
}

function haversine(from: LatLngPoint, to: LatLngPoint): number {
  const radius = 6_371_000;
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const dLat = lat2 - lat1;
  const dLng = ((to.lng - from.lng) * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
}
