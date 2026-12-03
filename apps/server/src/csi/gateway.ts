import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  csiSimToServerMessageSchema,
  decodeCsiVideoFrame,
  type Actor,
  type CsiDroneDetection,
  type CsiDroneEvent,
  type CsiDronePosition,
  type CsiDroneCamera,
  type CsiDroneRegister,
  type CsiDroneTelemetry,
  type CsiServerAck,
  type CsiServerRequestNotify,
  type CsiStreamDescriptor,
  type DroneStreamStateValue,
  type IncidentEvent,
  type TelemetryValue,
} from '@lir/shared';
import type { PrismaClient } from '@prisma/client';
import type { FastifyBaseLogger } from 'fastify';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { EventStore } from '../events/eventStore.js';
import { recordPosition } from '../positions/recordPosition.js';
import { shouldAppendPositionEvent, type PositionPoint } from '../positions/thin.js';
import { normalizeSampleTimestamps } from '../positions/timestamps.js';
import { cameraField, cameraViewForTelemetry } from './cameraView.js';
import { detectionPayload } from './detectionEvent.js';
import { detectionAlertMessage, detectionPlace } from './detectionPlace.js';
import { FrameArchive } from './frameArchive.js';
import { ensureStream, nextStreamState, type StreamHealth } from './streamHealth.js';
import { getSite } from '../sites.js';
import type { PrioritySendScheduler } from '../realtime/scheduler.js';

export const CSI_WS_PATH = '/csi';
export const CSI_TELEMETRY_LOG_INTERVAL_MS = 1_000;
export const CSI_LINK_LOSS_TIMEOUT_MS = 5_000;
export const CSI_LINK_CHECK_INTERVAL_MS = 1_000;
/** Simulator-sourced log actor used when a connection has no simulator id yet. */
export const CSI_SYSTEM_ACTOR: Actor = { kind: 'simulator', id: 'csi' };

export interface CsiLatestTelemetry {
  capturedAt: number;
  receivedAt: number;
  position: CsiDronePosition;
  camera?: CsiDroneCamera;
  fields: Record<string, TelemetryValue>;
}

export interface CsiDroneRuntime {
  id: string;
  simulatorId: string | null;
  name: string;
  model: string;
  capabilities: string[];
  streams: CsiStreamDescriptor[];
  status: string;
  sourceConnected: boolean;
  linkLost: boolean;
  registeredAt: number;
  lastTelemetryAt: number;
  lastVideoAt: number | null;
  latestTelemetry: CsiLatestTelemetry | null;
  latestDetections: CsiDroneDetection[];
  lastTelemetryLoggedAtByIncident: Map<string, number>;
  lastPositionLoggedByIncident: Map<string, PositionPoint>;
  lastStreamStateByIncident: Map<string, DroneStreamStateValue>;
  streamHealth: Map<string, StreamHealth>;
}

export interface AvailableDroneSummary {
  id: string;
  name: string;
  model: string;
  source: string;
  capabilities: string[];
  streams: CsiStreamDescriptor[];
  status: string;
  sourceConnected: boolean;
  linkLost: boolean;
  lastTelemetryAt: number;
  latestTelemetry: CsiLatestTelemetry | null;
  attached: boolean;
}

interface SimulatorSession {
  simulatorId: string | null;
  name: string | null;
  version: string | null;
  socket: WebSocket;
  droneIds: Set<string>;
}

export interface CsiGatewayOptions {
  simApiKey: string;
  prisma: PrismaClient;
  eventStore: EventStore;
  getScheduler?: () => PrioritySendScheduler | undefined;
  logger: FastifyBaseLogger;
  telemetryLogIntervalMs?: number;
  linkLossTimeoutMs?: number;
  linkCheckIntervalMs?: number;
  now?: () => number;
  autoStartWatchdog?: boolean;
  uploadDir?: string;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function verifySimApiKey(provided: string | string[] | undefined, expected: string): boolean {
  const key = Array.isArray(provided) ? provided[0] : provided;
  if (typeof key !== 'string' || key.length === 0) return false;
  return timingSafeEqual(sha256(key), sha256(expected));
}

function rawDataToUint8Array(data: RawData): Uint8Array {
  if (Buffer.isBuffer(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data)) {
    const buf = Buffer.concat(data);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new Uint8Array(data);
}

export class CsiGateway {
  readonly wss: WebSocketServer;
  private readonly simApiKey: string;
  private readonly prisma: PrismaClient;
  private readonly eventStore: EventStore;
  private readonly getScheduler?: () => PrioritySendScheduler | undefined;
  private readonly logger: FastifyBaseLogger;
  private readonly telemetryLogIntervalMs: number;
  private readonly linkLossTimeoutMs: number;
  private readonly linkCheckIntervalMs: number;
  private readonly now: () => number;
  private readonly archive: FrameArchive | null;

  private readonly simulators = new Set<SimulatorSession>();
  private readonly drones = new Map<string, CsiDroneRuntime>();
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private attachedServer: HttpServer | null = null;
  private upgradeHandler: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | null =
    null;
  private closing = false;

  constructor(options: CsiGatewayOptions) {
    this.simApiKey = options.simApiKey;
    this.prisma = options.prisma;
    this.eventStore = options.eventStore;
    this.getScheduler = options.getScheduler;
    this.logger = options.logger;
    this.telemetryLogIntervalMs = options.telemetryLogIntervalMs ?? CSI_TELEMETRY_LOG_INTERVAL_MS;
    this.linkLossTimeoutMs = options.linkLossTimeoutMs ?? CSI_LINK_LOSS_TIMEOUT_MS;
    this.linkCheckIntervalMs = options.linkCheckIntervalMs ?? CSI_LINK_CHECK_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.archive = options.uploadDir
      ? new FrameArchive(options.uploadDir, options.prisma, options.eventStore)
      : null;
    this.wss = new WebSocketServer({ noServer: true });

    if (options.autoStartWatchdog ?? true) {
      this.startWatchdog();
    }
  }

  attach(server: HttpServer): void {
    if (this.attachedServer === server) return;
    this.attachedServer = server;
    this.upgradeHandler = (req, socket, head) => {
      let pathname: string;
      try {
        pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      } catch {
        pathname = '';
      }
      if (pathname !== CSI_WS_PATH) return;

      if (!verifySimApiKey(req.headers['x-sim-key'], this.simApiKey)) {
        socket.write(
          'HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nUnauthorized\n',
        );
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws);
      });
    };
    server.on('upgrade', this.upgradeHandler);
  }

  startWatchdog(): void {
    if (this.watchdogTimer !== null) return;
    this.watchdogTimer = setInterval(() => {
      void this.checkLinkLosses().catch((error: unknown) => {
        this.logger.error({ err: error }, 'CSI link-loss check failed');
      });
    }, this.linkCheckIntervalMs);
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.attachedServer && this.upgradeHandler) {
      this.attachedServer.off('upgrade', this.upgradeHandler);
      this.attachedServer = null;
      this.upgradeHandler = null;
    }
    for (const session of this.simulators) {
      session.socket.terminate();
    }
    this.simulators.clear();
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  getDroneRuntime(droneId: string): CsiDroneRuntime | undefined {
    return this.drones.get(droneId);
  }

  getConnectedSimulatorCount(): number {
    return this.simulators.size;
  }

  async checkLinkLosses(): Promise<void> {
    if (this.closing) return;
    const currentTime = this.now();
    for (const drone of this.drones.values()) {
      if (this.closing) return;
      if (!drone.sourceConnected || drone.linkLost) continue;
      if (currentTime - drone.lastTelemetryAt < this.linkLossTimeoutMs) continue;

      await this.markDroneLinkLost(drone, currentTime, 'No telemetry received for 5 s');
    }
    await this.evaluateStreamHealth();
  }

  noteSnapshotRequest(incidentId: string, droneId: string, streamId?: string): void {
    const at = this.now();
    if (!this.archive) return;
    if (streamId) {
      void this.archive.noteInterest(incidentId, droneId, streamId, at);
      return;
    }
    void this.archive.noteInterestForDrone(incidentId, droneId, at);
  }

  /** Tell the simulator stand-in about new requests and accepted ones (Cockpit flies the drone). */
  notifyDroneRequest(event: IncidentEvent): void {
    if (event.type !== 'drone_request.created' && event.type !== 'drone_request.updated') return;
    if (event.type === 'drone_request.updated' && event.payload.status !== 'accepted') return;
    const notify: CsiServerRequestNotify = {
      type: 'server.request.notify',
      incidentId: event.incidentId,
      requestId: event.payload.id,
      kind: event.payload.kind,
      target: event.payload.target,
      note: event.payload.note,
      ...(event.payload.assignedDroneId !== undefined
        ? { assignedDroneId: event.payload.assignedDroneId }
        : {}),
      status: event.payload.status,
      ...(event.payload.targetLabel ? { targetLabel: event.payload.targetLabel } : {}),
      createdAt: event.payload.timestamps.createdAt,
    };
    const encoded = JSON.stringify(notify);
    for (const session of this.simulators) {
      if (session.socket.readyState === WebSocket.OPEN) {
        session.socket.send(encoded);
      }
    }
  }

  async listAvailableDrones(incidentId: string): Promise<AvailableDroneSummary[]> {
    const [dbDrones, activeAssignments] = await Promise.all([
      this.prisma.drone.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.incidentDrone.findMany({
        where: { incidentId, detachedAt: null },
        select: { droneId: true },
      }),
    ]);

    const attachedSet = new Set(activeAssignments.map((row) => row.droneId));
    const merged = new Map<string, AvailableDroneSummary>();

    for (const row of dbDrones) {
      const runtime = this.drones.get(row.id);
      merged.set(row.id, {
        id: row.id,
        name: runtime?.name ?? row.name,
        model: runtime?.model ?? row.model,
        source: row.source,
        capabilities: runtime?.capabilities ?? row.capabilities,
        streams: runtime?.streams ?? [],
        status: runtime?.status ?? row.status,
        sourceConnected: runtime?.sourceConnected ?? false,
        linkLost: runtime?.linkLost ?? false,
        lastTelemetryAt: runtime?.lastTelemetryAt ?? Number(row.lastTelemetryAt),
        latestTelemetry: runtime?.latestTelemetry ?? null,
        attached: attachedSet.has(row.id),
      });
    }

    for (const runtime of this.drones.values()) {
      if (merged.has(runtime.id)) continue;
      merged.set(runtime.id, {
        id: runtime.id,
        name: runtime.name,
        model: runtime.model,
        source: runtime.simulatorId ? `csi:${runtime.simulatorId}` : 'csi',
        capabilities: [...runtime.capabilities],
        streams: [...runtime.streams],
        status: runtime.status,
        sourceConnected: runtime.sourceConnected,
        linkLost: runtime.linkLost,
        lastTelemetryAt: runtime.lastTelemetryAt,
        latestTelemetry: runtime.latestTelemetry,
        attached: attachedSet.has(runtime.id),
      });
    }

    return Array.from(merged.values());
  }

  async attachDroneToIncident(
    incidentId: string,
    droneId: string,
    actor: Actor,
  ): Promise<AvailableDroneSummary | null> {
    const dbDrone = await this.prisma.drone.findUnique({ where: { id: droneId } });
    const runtime = this.drones.get(droneId);
    if (!dbDrone && !runtime) {
      return null;
    }

    const now = this.now();
    const name = runtime?.name ?? dbDrone!.name;
    const model = runtime?.model ?? dbDrone!.model;
    const source = dbDrone?.source ?? (runtime?.simulatorId ? `csi:${runtime.simulatorId}` : 'csi');
    const capabilities = runtime?.capabilities ?? dbDrone!.capabilities;
    const status = runtime?.status ?? dbDrone!.status;
    const lastTelemetryAt = runtime?.lastTelemetryAt ?? Number(dbDrone!.lastTelemetryAt);

    await this.prisma.$transaction(async (tx) => {
      if (!dbDrone && runtime) {
        await tx.drone.create({
          data: {
            id: droneId,
            name,
            model,
            source,
            capabilities,
            status,
            lastTelemetryAt: BigInt(lastTelemetryAt),
          },
        });
      }
      await tx.incidentDrone.upsert({
        where: { incidentId_droneId: { incidentId, droneId } },
        create: { incidentId, droneId, attachedAt: BigInt(now) },
        update: { detachedAt: null },
      });
    });

    await this.eventStore.append(incidentId, 'drone.registered', actor, now, {
      id: droneId,
      name,
      model,
      source,
      capabilities,
      status,
      lastTelemetryAt,
    });

    if (runtime) {
      const streamState: DroneStreamStateValue = runtime.sourceConnected
        ? runtime.lastVideoAt !== null
          ? 'live'
          : 'unavailable'
        : 'disconnected';
      if (streamState !== 'unavailable') {
        runtime.lastStreamStateByIncident.set(incidentId, streamState);
        await this.eventStore.append(incidentId, 'drone.stream.state', CSI_SYSTEM_ACTOR, now, {
          droneId,
          state: streamState,
        });
      }
      if (runtime.latestTelemetry) {
        runtime.lastTelemetryLoggedAtByIncident.set(incidentId, now);
        const camera = cameraViewForTelemetry(
          runtime.streams,
          runtime.latestTelemetry.position,
          runtime.latestTelemetry.camera,
        );
        await this.eventStore.append(incidentId, 'drone.telemetry.sampled', CSI_SYSTEM_ACTOR, now, {
          droneId,
          capturedAt: runtime.latestTelemetry.capturedAt,
          receivedAt: runtime.latestTelemetry.receivedAt,
          fields: runtime.latestTelemetry.fields,
          ...(camera ? { camera } : {}),
        });
        await recordPosition(this.prisma, this.eventStore, {
          incidentId,
          subjectKind: 'drone',
          subjectId: droneId,
          lat: runtime.latestTelemetry.position.lat,
          lng: runtime.latestTelemetry.position.lng,
          heading: runtime.latestTelemetry.position.headingDeg,
          capturedAt: runtime.latestTelemetry.capturedAt,
          receivedAt: runtime.latestTelemetry.receivedAt,
          actor: CSI_SYSTEM_ACTOR,
          occurredAt: now,
          logger: this.logger,
        });
        runtime.lastPositionLoggedByIncident.set(incidentId, {
          lat: runtime.latestTelemetry.position.lat,
          lng: runtime.latestTelemetry.position.lng,
          receivedAt: runtime.latestTelemetry.receivedAt,
        });
      }
    }

    return {
      id: droneId,
      name,
      model,
      source,
      capabilities,
      streams: runtime?.streams ?? [],
      status,
      sourceConnected: runtime?.sourceConnected ?? false,
      linkLost: runtime?.linkLost ?? false,
      lastTelemetryAt,
      latestTelemetry: runtime?.latestTelemetry ?? null,
      attached: true,
    };
  }

  async detachDroneFromIncident(
    incidentId: string,
    droneId: string,
    actor: Actor,
  ): Promise<boolean> {
    const existing = await this.prisma.incidentDrone.findUnique({
      where: { incidentId_droneId: { incidentId, droneId } },
    });
    if (!existing || existing.detachedAt !== null) {
      return false;
    }

    const now = this.now();
    await this.prisma.incidentDrone.update({
      where: { incidentId_droneId: { incidentId, droneId } },
      data: { detachedAt: BigInt(now) },
    });

    const runtime = this.drones.get(droneId);
    runtime?.lastTelemetryLoggedAtByIncident.delete(incidentId);
    runtime?.lastPositionLoggedByIncident.delete(incidentId);
    runtime?.lastStreamStateByIncident.delete(incidentId);

    await this.eventStore.append(incidentId, 'drone.removed', actor, now, { droneId });
    return true;
  }

  private handleConnection(ws: WebSocket): void {
    const session: SimulatorSession = {
      simulatorId: null,
      name: null,
      version: null,
      socket: ws,
      droneIds: new Set(),
    };
    this.simulators.add(session);

    let queue = Promise.resolve();
    const enqueue = (task: () => Promise<void>) => {
      queue = queue
        .then(() => (this.closing ? undefined : task()))
        .catch((error: unknown) => {
          if (!this.closing) {
            this.logger.error({ err: error }, 'CSI message handler error');
          }
        });
    };

    ws.on('message', (data: RawData, isBinary: boolean) => {
      enqueue(() =>
        isBinary ? this.handleBinaryFrame(session, data) : this.handleTextFrame(session, data),
      );
    });

    ws.once('close', () => {
      this.simulators.delete(session);
      enqueue(() => this.handleSimulatorDisconnect(session));
    });
  }

  private sendAck(session: SimulatorSession, ack: Omit<CsiServerAck, 'type' | 'serverTime'>): void {
    if (session.socket.readyState !== WebSocket.OPEN) return;
    const payload: CsiServerAck = {
      type: 'server.ack',
      serverTime: this.now(),
      ...ack,
    };
    session.socket.send(JSON.stringify(payload));
  }

  private async handleTextFrame(session: SimulatorSession, data: RawData): Promise<void> {
    const rawText = Buffer.from(rawDataToUint8Array(data)).toString('utf8');
    let json: unknown;
    try {
      json = JSON.parse(rawText);
    } catch {
      this.sendAck(session, {
        ackType: 'unknown',
        ok: false,
        code: 'invalid_json',
        error: 'Malformed JSON text frame.',
      });
      return;
    }

    const parsed = csiSimToServerMessageSchema.safeParse(json);
    const maybeMessageId =
      typeof json === 'object' &&
      json !== null &&
      'messageId' in json &&
      typeof json.messageId === 'string'
        ? json.messageId
        : undefined;
    const maybeType =
      typeof json === 'object' && json !== null && 'type' in json && typeof json.type === 'string'
        ? json.type
        : 'unknown';

    if (!parsed.success) {
      this.sendAck(session, {
        ackType: maybeType,
        ...(maybeMessageId !== undefined ? { messageId: maybeMessageId } : {}),
        ok: false,
        code: 'invalid_payload',
        error: parsed.error.issues[0]?.message ?? 'Invalid CSI message payload.',
      });
      return;
    }

    const msg = parsed.data;
    if (msg.type === 'sim.hello') {
      session.simulatorId = msg.simulatorId;
      session.name = msg.name;
      session.version = msg.version;
      this.sendAck(session, {
        ackType: 'sim.hello',
        ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
        ok: true,
      });
      return;
    }

    if (!session.simulatorId) {
      this.sendAck(session, {
        ackType: msg.type,
        ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
        ok: false,
        code: 'hello_required',
        error: 'Send sim.hello before drone messages.',
      });
      return;
    }

    switch (msg.type) {
      case 'drone.register':
        await this.handleDroneRegister(session, msg);
        return;
      case 'drone.telemetry':
        await this.handleDroneTelemetry(session, msg);
        return;
      case 'drone.event':
        await this.handleDroneEvent(session, msg);
        return;
      case 'drone.detection':
        await this.handleDroneDetection(session, msg);
        return;
      case 'drone.unregister':
        await this.handleDroneUnregister(session, msg.droneId, msg.messageId);
        return;
    }
  }

  private async handleBinaryFrame(session: SimulatorSession, data: RawData): Promise<void> {
    if (!session.simulatorId) {
      this.sendAck(session, {
        ackType: 'video.frame',
        ok: false,
        code: 'hello_required',
        error: 'Send sim.hello before video frames.',
      });
      return;
    }

    let decoded: ReturnType<typeof decodeCsiVideoFrame>;
    try {
      decoded = decodeCsiVideoFrame(rawDataToUint8Array(data));
    } catch (error) {
      this.sendAck(session, {
        ackType: 'video.frame',
        ok: false,
        code: 'invalid_frame',
        error: error instanceof Error ? error.message : 'Invalid binary video frame.',
      });
      return;
    }

    const { header, payload } = decoded;
    const drone = this.drones.get(header.droneId);
    if (!drone) {
      this.sendAck(session, {
        ackType: 'video.frame',
        droneId: header.droneId,
        ok: false,
        code: 'unknown_drone',
        error: 'Drone is not registered.',
      });
      return;
    }

    const receivedAt = this.now();
    const normalized = normalizeSampleTimestamps(header.capturedAt, receivedAt, this.logger, {
      kind: 'csi.video',
      droneId: header.droneId,
      streamId: header.streamId,
    });
    drone.lastVideoAt = receivedAt;
    const health = ensureStream(drone, header.streamId);
    health.lastFrameAt = receivedAt;
    health.stopped = false;

    const dataUrl = `data:${header.mime};base64,${Buffer.from(payload).toString('base64')}`;
    const scheduler = this.getScheduler?.();
    const incidentIds = await this.getAttachedActiveIncidentIds(header.droneId);
    const actor = this.actorFor(session.simulatorId);
    const position = drone.latestTelemetry?.position;

    for (const incidentId of incidentIds) {
      await this.emitStreamState(drone, incidentId, header.streamId, 'live', receivedAt, actor);
      scheduler?.enqueueVideoFrame(incidentId, {
        droneId: header.droneId,
        streamId: header.streamId,
        capturedAt: normalized.capturedAt,
        frameId: `${header.streamId}:${header.frameNo}`,
        data: dataUrl,
        width: header.width,
        height: header.height,
      });
      await this.archive?.accept({
        incidentId,
        droneId: header.droneId,
        streamId: header.streamId,
        frameNo: header.frameNo,
        jpeg: payload,
        width: header.width,
        height: header.height,
        capturedAt: normalized.capturedAt,
        receivedAt,
        ...(position
          ? { lat: position.lat, lng: position.lng, headingDeg: position.headingDeg }
          : {}),
        actor,
      });
    }
  }

  private async handleDroneRegister(
    session: SimulatorSession,
    msg: CsiDroneRegister,
  ): Promise<void> {
    const now = this.now();
    session.droneIds.add(msg.droneId);

    const existing = this.drones.get(msg.droneId);
    const runtime: CsiDroneRuntime = existing
      ? {
          ...existing,
          simulatorId: session.simulatorId,
          name: msg.name,
          model: msg.model,
          capabilities: [...msg.capabilities],
          streams: [...msg.streams],
          status: 'connected',
          sourceConnected: true,
          linkLost: false,
          lastTelemetryAt: now,
          streamHealth: existing.streamHealth ?? new Map(),
        }
      : {
          id: msg.droneId,
          simulatorId: session.simulatorId,
          name: msg.name,
          model: msg.model,
          capabilities: [...msg.capabilities],
          streams: [...msg.streams],
          status: 'connected',
          sourceConnected: true,
          linkLost: false,
          registeredAt: now,
          lastTelemetryAt: now,
          lastVideoAt: null,
          latestTelemetry: null,
          latestDetections: [],
          lastTelemetryLoggedAtByIncident: new Map(),
          lastPositionLoggedByIncident: new Map(),
          lastStreamStateByIncident: new Map(),
          streamHealth: new Map(),
        };
    this.drones.set(msg.droneId, runtime);

    const source = `csi:${session.simulatorId}`;
    await this.prisma.drone.upsert({
      where: { id: msg.droneId },
      create: {
        id: msg.droneId,
        name: msg.name,
        model: msg.model,
        source,
        capabilities: msg.capabilities,
        status: 'connected',
        lastTelemetryAt: BigInt(now),
      },
      update: {
        name: msg.name,
        model: msg.model,
        source,
        capabilities: msg.capabilities,
        status: 'connected',
        lastTelemetryAt: BigInt(now),
      },
    });

    const incidentIds = await this.getAttachedActiveIncidentIds(msg.droneId);
    for (const incidentId of incidentIds) {
      await this.eventStore.append(incidentId, 'drone.registered', CSI_SYSTEM_ACTOR, now, {
        id: msg.droneId,
        name: msg.name,
        model: msg.model,
        source,
        capabilities: msg.capabilities,
        status: 'connected',
        lastTelemetryAt: now,
      });
    }

    this.sendAck(session, {
      ackType: 'drone.register',
      ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
      droneId: msg.droneId,
      ok: true,
    });
  }

  private async handleDroneTelemetry(
    session: SimulatorSession,
    msg: CsiDroneTelemetry,
  ): Promise<void> {
    const drone = this.drones.get(msg.droneId);
    if (!drone) {
      this.sendAck(session, {
        ackType: 'drone.telemetry',
        ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
        droneId: msg.droneId,
        ok: false,
        code: 'unknown_drone',
        error: 'Drone must be registered before sending telemetry.',
      });
      return;
    }

    const receivedAt = this.now();
    const normalized = normalizeSampleTimestamps(msg.capturedAt, receivedAt, this.logger, {
      kind: 'csi.telemetry',
      droneId: msg.droneId,
    });

    const wasLinkLost = drone.linkLost;
    drone.lastTelemetryAt = receivedAt;
    drone.sourceConnected = true;
    drone.linkLost = false;
    drone.status = 'connected';
    drone.latestTelemetry = {
      capturedAt: normalized.capturedAt,
      receivedAt: normalized.receivedAt,
      position: msg.position,
      ...(msg.camera !== undefined ? { camera: msg.camera } : {}),
      fields: { ...msg.fields },
    };

    await this.prisma.drone.updateMany({
      where: { id: msg.droneId },
      data: { status: 'connected', lastTelemetryAt: BigInt(receivedAt) },
    });

    const incidentIds = await this.getAttachedActiveIncidentIds(msg.droneId);
    for (const incidentId of incidentIds) {
      if (wasLinkLost) {
        await this.eventStore.append(incidentId, 'drone.event', CSI_SYSTEM_ACTOR, receivedAt, {
          droneId: msg.droneId,
          name: 'link_restored',
          detail: 'Telemetry link restored',
        });
      }

      const lastLoggedAt = drone.lastTelemetryLoggedAtByIncident.get(incidentId);
      if (lastLoggedAt === undefined || receivedAt - lastLoggedAt >= this.telemetryLogIntervalMs) {
        drone.lastTelemetryLoggedAtByIncident.set(incidentId, receivedAt);
        await this.eventStore.append(
          incidentId,
          'drone.telemetry.sampled',
          CSI_SYSTEM_ACTOR,
          receivedAt,
          {
            droneId: msg.droneId,
            capturedAt: normalized.capturedAt,
            receivedAt: normalized.receivedAt,
            fields: msg.fields,
            ...cameraField(cameraViewForTelemetry(drone.streams, msg.position, msg.camera)),
          },
        );
      } else {
        this.getScheduler?.()?.enqueueLiveTelemetry(incidentId, {
          droneId: msg.droneId,
          capturedAt: normalized.capturedAt,
          receivedAt: normalized.receivedAt,
          fields: msg.fields,
          position: {
            lat: msg.position.lat,
            lng: msg.position.lng,
            headingDeg: msg.position.headingDeg,
          },
          ...cameraField(cameraViewForTelemetry(drone.streams, msg.position, msg.camera)),
        });
      }

      const previousPosition = drone.lastPositionLoggedByIncident.get(incidentId);
      const nextPosition: PositionPoint = {
        lat: msg.position.lat,
        lng: msg.position.lng,
        receivedAt: normalized.receivedAt,
      };
      if (shouldAppendPositionEvent(previousPosition, nextPosition)) {
        await recordPosition(this.prisma, this.eventStore, {
          incidentId,
          subjectKind: 'drone',
          subjectId: msg.droneId,
          lat: msg.position.lat,
          lng: msg.position.lng,
          heading: msg.position.headingDeg,
          capturedAt: normalized.capturedAt,
          receivedAt: normalized.receivedAt,
          actor: CSI_SYSTEM_ACTOR,
          occurredAt: receivedAt,
          logger: this.logger,
        });
        drone.lastPositionLoggedByIncident.set(incidentId, nextPosition);
      }
    }

    this.sendAck(session, {
      ackType: 'drone.telemetry',
      ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
      droneId: msg.droneId,
      ok: true,
    });
  }

  private async handleDroneEvent(session: SimulatorSession, msg: CsiDroneEvent): Promise<void> {
    const drone = this.drones.get(msg.droneId);
    if (!drone) {
      this.sendAck(session, {
        ackType: 'drone.event',
        ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
        droneId: msg.droneId,
        ok: false,
        code: 'unknown_drone',
        error: 'Drone must be registered before sending events.',
      });
      return;
    }

    const receivedAt = this.now();
    const streamId = typeof msg.data?.streamId === 'string' ? msg.data.streamId : undefined;
    if (msg.kind === 'link_lost') {
      drone.sourceConnected = false;
      drone.linkLost = true;
      drone.status = 'disconnected';
    } else if (msg.kind === 'link_restored') {
      drone.sourceConnected = true;
      drone.linkLost = false;
      drone.status = 'connected';
      drone.lastTelemetryAt = receivedAt;
    } else if (msg.kind === 'stream_stopped' && streamId) {
      ensureStream(drone, streamId).stopped = true;
    } else if (msg.kind === 'stream_started' && streamId) {
      const health = ensureStream(drone, streamId);
      health.stopped = false;
    } else if (msg.kind === 'landed') {
      drone.status = 'landed';
    } else if (msg.kind === 'took_off') {
      drone.status = 'airborne';
    }

    await this.prisma.drone.updateMany({
      where: { id: msg.droneId },
      data: { status: drone.status },
    });

    const incidentIds = await this.getAttachedActiveIncidentIds(msg.droneId);
    const actor = this.actorFor(session.simulatorId);
    for (const incidentId of incidentIds) {
      if (msg.kind === 'link_lost') {
        await this.disconnectStreams(drone, incidentId, receivedAt, actor);
      } else if (msg.kind === 'stream_stopped' && streamId) {
        await this.emitStreamState(drone, incidentId, streamId, 'stopped', receivedAt, actor);
      } else if (msg.kind === 'stream_started' && streamId) {
        const health = ensureStream(drone, streamId);
        const resumed = nextStreamState({
          now: receivedAt,
          lastFrameAt: health.lastFrameAt,
          lastTelemetryAt: drone.lastTelemetryAt,
          telemetryFreshMs: this.linkLossTimeoutMs,
          stopped: false,
          linkLost: false,
        });
        if (resumed) {
          await this.emitStreamState(drone, incidentId, streamId, resumed, receivedAt, actor);
        }
      }
      await this.eventStore.append(incidentId, 'drone.event', actor, receivedAt, {
        droneId: msg.droneId,
        name: msg.kind,
        detail: msg.message,
      });
    }

    this.sendAck(session, {
      ackType: 'drone.event',
      ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
      droneId: msg.droneId,
      ok: true,
    });
  }

  private async handleDroneDetection(
    session: SimulatorSession,
    msg: CsiDroneDetection,
  ): Promise<void> {
    const drone = this.drones.get(msg.droneId);
    if (!drone) {
      this.sendAck(session, {
        ackType: 'drone.detection',
        ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
        droneId: msg.droneId,
        ok: false,
        code: 'unknown_drone',
        error: 'Drone must be registered before sending detections.',
      });
      return;
    }

    drone.latestDetections.push(msg);
    if (drone.latestDetections.length > 20) {
      drone.latestDetections.shift();
    }

    const receivedAt = this.now();
    const incidentIds = await this.getAttachedActiveIncidentIds(msg.droneId);
    const actor = this.actorFor(session.simulatorId);
    for (const incidentId of incidentIds) {
      const site = await this.siteForIncident(incidentId);
      const place = detectionPlace(site, msg.lat, msg.lng);
      const detail = place
        ? `${msg.label} (${Math.round(msg.confidence * 100)}%) on ${place.phrase} [${msg.streamId}]`
        : `${msg.label} (${Math.round(msg.confidence * 100)}%) @ ${msg.lat.toFixed(5)}, ${msg.lng.toFixed(5)} [${msg.streamId}]`;
      await this.eventStore.append(incidentId, 'drone.event', actor, receivedAt, {
        droneId: msg.droneId,
        name: 'detection',
        detail,
        detection: detectionPayload(msg),
      });
      await this.eventStore.append(incidentId, 'alert.raised', actor, receivedAt, {
        id: randomUUID(),
        kind: 'custom',
        severity: msg.label === 'hotspot' ? 'critical' : 'warn',
        subject: { droneId: msg.droneId },
        message: detectionAlertMessage({
          streamId: msg.streamId,
          label: msg.label,
          ...(place ? { place: place.phrase } : {}),
        }),
        createdAt: receivedAt,
      });
      await this.archive?.noteInterest(incidentId, msg.droneId, msg.streamId, receivedAt);
    }

    this.sendAck(session, {
      ackType: 'drone.detection',
      ...(msg.messageId !== undefined ? { messageId: msg.messageId } : {}),
      droneId: msg.droneId,
      ok: true,
    });
  }

  private async handleDroneUnregister(
    session: SimulatorSession,
    droneId: string,
    messageId?: string,
  ): Promise<void> {
    const drone = this.drones.get(droneId);
    if (drone) {
      drone.sourceConnected = false;
      drone.status = 'offline';
      drone.simulatorId = null;
    }
    session.droneIds.delete(droneId);

    const now = this.now();
    await this.prisma.drone.updateMany({
      where: { id: droneId },
      data: { status: 'offline' },
    });

    const incidentIds = await this.getAttachedActiveIncidentIds(droneId);
    const actor = this.actorFor(drone?.simulatorId ?? session.simulatorId);
    for (const incidentId of incidentIds) {
      if (drone) await this.disconnectStreams(drone, incidentId, now, actor);
      await this.eventStore.append(incidentId, 'drone.event', actor, now, {
        droneId,
        name: 'unregistered',
        detail: 'Drone unregistered by simulator',
      });
    }

    this.sendAck(session, {
      ackType: 'drone.unregister',
      ...(messageId !== undefined ? { messageId } : {}),
      droneId,
      ok: true,
    });
  }

  private async handleSimulatorDisconnect(session: SimulatorSession): Promise<void> {
    if (this.closing) return;
    const now = this.now();
    for (const droneId of session.droneIds) {
      if (this.closing) return;
      const drone = this.drones.get(droneId);
      if (!drone || drone.simulatorId !== session.simulatorId) continue;
      if (!drone.linkLost && drone.sourceConnected) {
        await this.markDroneLinkLost(drone, now, 'Simulator connection closed');
      }
      drone.simulatorId = null;
    }
  }

  private async markDroneLinkLost(
    drone: CsiDroneRuntime,
    now: number,
    detail: string,
  ): Promise<void> {
    drone.linkLost = true;
    drone.sourceConnected = false;
    drone.status = 'disconnected';

    await this.prisma.drone.updateMany({
      where: { id: drone.id },
      data: { status: 'disconnected' },
    });

    const incidentIds = await this.getAttachedActiveIncidentIds(drone.id);
    const actor = this.actorFor(drone.simulatorId);
    for (const incidentId of incidentIds) {
      await this.disconnectStreams(drone, incidentId, now, actor);
      await this.eventStore.append(incidentId, 'drone.event', actor, now, {
        droneId: drone.id,
        name: 'link_lost',
        detail,
      });
    }
  }

  private actorFor(simulatorId: string | null | undefined): Actor {
    return { kind: 'simulator', id: simulatorId && simulatorId.length > 0 ? simulatorId : 'csi' };
  }

  private async siteForIncident(incidentId: string) {
    const incident = await this.prisma.incident.findUnique({
      where: { id: incidentId },
      select: { siteId: true },
    });
    return incident?.siteId ? getSite(incident.siteId) : undefined;
  }

  private async emitStreamState(
    drone: CsiDroneRuntime,
    incidentId: string,
    streamId: string | undefined,
    state: DroneStreamStateValue,
    at: number,
    actor: Actor,
  ): Promise<void> {
    if (streamId) {
      const health = ensureStream(drone, streamId);
      if (health.stateByIncident.get(incidentId) === state) return;
      health.stateByIncident.set(incidentId, state);
    } else if (drone.lastStreamStateByIncident.get(incidentId) === state) {
      return;
    }
    drone.lastStreamStateByIncident.set(incidentId, state);
    await this.eventStore.append(incidentId, 'drone.stream.state', actor, at, {
      droneId: drone.id,
      ...(streamId ? { streamId } : {}),
      state,
    });
  }

  private async disconnectStreams(
    drone: CsiDroneRuntime,
    incidentId: string,
    at: number,
    actor: Actor,
  ): Promise<void> {
    if (drone.streamHealth.size === 0) {
      await this.emitStreamState(drone, incidentId, undefined, 'disconnected', at, actor);
      return;
    }
    for (const streamId of drone.streamHealth.keys()) {
      await this.emitStreamState(drone, incidentId, streamId, 'disconnected', at, actor);
    }
  }

  private async evaluateStreamHealth(): Promise<void> {
    const now = this.now();
    for (const drone of this.drones.values()) {
      if (drone.streamHealth.size === 0) continue;
      const incidentIds = await this.getAttachedActiveIncidentIds(drone.id);
      for (const incidentId of incidentIds) {
        for (const [streamId, health] of drone.streamHealth) {
          const state = nextStreamState({
            now,
            lastFrameAt: health.lastFrameAt,
            lastTelemetryAt: drone.lastTelemetryAt,
            telemetryFreshMs: this.linkLossTimeoutMs,
            stopped: health.stopped,
            linkLost: drone.linkLost || !drone.sourceConnected,
          });
          if (!state) continue;
          await this.emitStreamState(
            drone,
            incidentId,
            streamId,
            state,
            now,
            this.actorFor(drone.simulatorId),
          );
        }
      }
    }
  }

  private async getAttachedActiveIncidentIds(droneId: string): Promise<string[]> {
    const assignments = await this.prisma.incidentDrone.findMany({
      where: {
        droneId,
        detachedAt: null,
        incident: { status: 'active' },
      },
      select: { incidentId: true },
    });
    return assignments.map((row) => row.incidentId);
  }
}
