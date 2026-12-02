import {
  CSI_VERSION,
  csiServerToSimMessageSchema,
  type CsiServerRequestNotify,
  type CsiSimToServerMessage,
} from '@lir/shared';
import WebSocket, { type RawData } from 'ws';
import { SimulatedDrone, type DroneSnapshot } from './droneModel.js';
import { DRONE_PROFILES, type DockLocation, type DroneModelProfile } from './profiles.js';
import { nextVideoPackets } from './video/publishFrames.js';
import { StreamControls, type StreamEncodeSettings } from './video/streamControls.js';

export interface IncomingDroneRequest extends CsiServerRequestNotify {
  receivedAt: number;
}

export interface SimulatorStatus {
  simulatorId: string;
  name: string;
  csiUrl: string;
  connected: boolean;
  telemetryHz: number;
  videoHz: number;
  telemetrySentCount: number;
  videoFramesSentCount: number;
  lastAckAt: number | null;
  lastError: string | null;
}

export interface DroneSimulatorServiceOptions {
  csiUrl: string;
  simApiKey: string;
  simulatorId?: string;
  simulatorName?: string;
  telemetryHz?: number;
  videoHz?: number;
  profiles?: readonly DroneModelProfile[];
  now?: () => number;
  autoConnect?: boolean;
  autoStartTimers?: boolean;
}

export class DroneSimulatorService {
  readonly simulatorId: string;
  readonly simulatorName: string;
  readonly csiUrl: string;
  readonly telemetryHz: number;
  readonly videoHz: number;

  private readonly simApiKey: string;
  private readonly now: () => number;
  private readonly drones = new Map<string, SimulatedDrone>();
  private readonly frameCounters = new Map<string, number>();
  private readonly streams = new StreamControls();
  private readonly incomingRequests: IncomingDroneRequest[] = [];

  private socket: WebSocket | null = null;
  private connected = false;
  private closing = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private telemetryTimer: ReturnType<typeof setInterval> | null = null;
  private videoTimer: ReturnType<typeof setInterval> | null = null;
  private lastStepAtMs: number;
  private telemetrySentCount = 0;
  private videoFramesSentCount = 0;
  private lastAckAt: number | null = null;
  private lastError: string | null = null;

  constructor(options: DroneSimulatorServiceOptions) {
    this.csiUrl = options.csiUrl;
    this.simApiKey = options.simApiKey;
    this.simulatorId = options.simulatorId ?? 'cockpit-sim-01';
    this.simulatorName = options.simulatorName ?? 'Cockpit Stand-In Simulator';
    this.telemetryHz = Math.max(0.5, options.telemetryHz ?? 5);
    this.videoHz = Math.min(5, Math.max(0, options.videoHz ?? 2));
    this.now = options.now ?? (() => Date.now());
    this.lastStepAtMs = this.now();

    const profiles = options.profiles ?? DRONE_PROFILES;
    for (const profile of profiles) {
      this.drones.set(profile.droneId, new SimulatedDrone(profile, this.lastStepAtMs));
    }

    if (options.autoConnect ?? false) {
      this.connect();
    }
    if (options.autoStartTimers ?? false) {
      this.startLoops();
    }
  }

  getDrone(droneId: string): SimulatedDrone | undefined {
    return this.drones.get(droneId);
  }

  addDrone(profile: DroneModelProfile): SimulatedDrone {
    const existing = this.drones.get(profile.droneId);
    if (existing) return existing;
    const drone = new SimulatedDrone(profile, this.now());
    this.drones.set(profile.droneId, drone);
    if (this.connected) {
      this.sendJson(drone.toRegisterMessage(`reg-${drone.droneId.slice(-4)}-${this.now()}`));
    }
    return drone;
  }

  publishCsi(message: CsiSimToServerMessage): void {
    this.sendJson(message);
  }

  listDroneSnapshots(): DroneSnapshot[] {
    const current = this.now();
    return Array.from(this.drones.values(), (drone) => drone.getSnapshot(current));
  }

  listDocks(): DockLocation[] {
    return Array.from(this.drones.values(), (drone) => drone.profile.dock);
  }

  getIncomingRequests(): IncomingDroneRequest[] {
    return [...this.incomingRequests];
  }

  getStatus(): SimulatorStatus {
    return {
      simulatorId: this.simulatorId,
      name: this.simulatorName,
      csiUrl: this.csiUrl,
      connected: this.connected,
      telemetryHz: this.telemetryHz,
      videoHz: this.videoHz,
      telemetrySentCount: this.telemetrySentCount,
      videoFramesSentCount: this.videoFramesSentCount,
      lastAckAt: this.lastAckAt,
      lastError: this.lastError,
    };
  }

  connect(): void {
    if (this.closing) return;
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return;

    const ws = new WebSocket(this.csiUrl, {
      headers: { 'x-sim-key': this.simApiKey },
    });
    this.socket = ws;

    ws.on('open', () => {
      if (this.closing || this.socket !== ws) return;
      this.connected = true;
      this.reconnectAttempt = 0;
      this.lastError = null;
      this.sendJson({
        type: 'sim.hello',
        messageId: `hello-${this.now()}`,
        simulatorId: this.simulatorId,
        version: CSI_VERSION,
        name: this.simulatorName,
      });
      for (const drone of this.drones.values()) {
        this.sendJson(drone.toRegisterMessage(`reg-${drone.droneId.slice(-4)}-${this.now()}`));
      }
    });

    ws.on('message', (raw: RawData) => {
      this.handleServerMessage(raw);
    });

    ws.on('error', (error: Error) => {
      this.lastError = error.message;
    });

    ws.on('close', () => {
      if (this.socket === ws) {
        this.socket = null;
      }
      this.connected = false;
      if (!this.closing) {
        this.scheduleReconnect();
      }
    });
  }

  startLoops(): void {
    if (this.telemetryTimer === null) {
      const telemetryMs = Math.max(20, Math.round(1_000 / this.telemetryHz));
      this.lastStepAtMs = this.now();
      this.telemetryTimer = setInterval(() => {
        const current = this.now();
        const dtSec = Math.max(0.01, (current - this.lastStepAtMs) / 1_000);
        this.lastStepAtMs = current;
        this.stepAndPublishTelemetry(dtSec, current);
      }, telemetryMs);
    }

    if (this.videoHz > 0 && this.videoTimer === null) {
      const videoMs = Math.max(200, Math.round(1_000 / this.videoHz));
      this.videoTimer = setInterval(() => {
        this.publishVideoFrames(this.now());
      }, videoMs);
    }
  }

  stepAndPublishTelemetry(dtSec: number, nowMs: number = this.now()): void {
    for (const drone of this.drones.values()) {
      const events = drone.step(dtSec, nowMs);
      for (const event of events) {
        this.sendJson(event);
      }
      const telemetry = drone.buildTelemetryMessage(nowMs);
      if (telemetry) {
        this.sendJson(telemetry);
        this.telemetrySentCount += 1;
      }
    }
  }

  freezeStream(droneId: string, streamId: string): void {
    this.streams.freeze(droneId, streamId);
  }
  resumeStream(droneId: string, streamId: string): void {
    this.streams.resume(droneId, streamId);
  }
  stopStream(droneId: string, streamId: string): void {
    this.streams.stop(droneId, streamId);
    this.publishCsi({
      type: 'drone.event',
      droneId,
      capturedAt: this.now(),
      kind: 'stream_stopped',
      severity: 'info',
      message: `Stream ${streamId} stopped`,
      data: { streamId },
    });
  }
  startStream(droneId: string, streamId: string): void {
    this.streams.start(droneId, streamId);
    this.publishCsi({
      type: 'drone.event',
      droneId,
      capturedAt: this.now(),
      kind: 'stream_started',
      severity: 'info',
      message: `Stream ${streamId} started`,
      data: { streamId },
    });
  }

  setStreamEncode(droneId: string, streamId: string, patch: Partial<StreamEncodeSettings>): void {
    this.streams.setEncode(droneId, streamId, patch);
  }

  publishVideoFrames(nowMs: number = this.now()): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    const packets = nextVideoPackets(this.drones.values(), this.streams, this.frameCounters, nowMs);
    for (const packet of packets) {
      this.socket.send(packet);
      this.videoFramesSentCount += 1;
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    this.connected = false;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.telemetryTimer !== null) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
    if (this.videoTimer !== null) {
      clearInterval(this.videoTimer);
      this.videoTimer = null;
    }
    if (this.socket) {
      for (const drone of this.drones.values()) {
        this.sendJson({ type: 'drone.unregister', droneId: drone.droneId });
      }
      this.socket.close();
      this.socket.terminate();
      this.socket = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.closing || this.reconnectTimer !== null) return;
    const delayMs = Math.min(5_000, 400 * 2 ** Math.min(4, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delayMs);
  }

  private sendJson(message: CsiSimToServerMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(message));
  }

  private handleServerMessage(raw: RawData): void {
    const text = Buffer.isBuffer(raw)
      ? raw.toString('utf8')
      : Array.isArray(raw)
        ? Buffer.concat(raw).toString('utf8')
        : Buffer.from(raw).toString('utf8');

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      return;
    }

    const parsed = csiServerToSimMessageSchema.safeParse(parsedJson);
    if (!parsed.success) return;

    const msg = parsed.data;
    if (msg.type === 'server.ack') {
      this.lastAckAt = this.now();
      if (!msg.ok && msg.error) {
        this.lastError = `${msg.code ?? 'ack_error'}: ${msg.error}`;
      }
      return;
    }

    if (msg.type === 'server.request.notify') {
      this.incomingRequests.unshift({ ...msg, receivedAt: this.now() });
      if (this.incomingRequests.length > 50) {
        this.incomingRequests.pop();
      }
    }
  }
}
