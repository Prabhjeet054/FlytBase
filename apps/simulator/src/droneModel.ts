import {
  bearingDeg,
  haversineMeters,
  type CsiDroneCamera,
  type CsiDroneEvent,
  type CsiDronePosition,
  type CsiDroneRegister,
  type CsiDroneTelemetry,
  type CsiStreamDescriptor,
  type TelemetryValue,
} from '@lir/shared';
import type { DroneModelProfile } from './profiles.js';

export type FlightMode =
  'docked' | 'taking_off' | 'hover' | 'waypoint' | 'orbit' | 'rth' | 'landing';

export interface WaypointTarget {
  lat: number;
  lng: number;
  altM: number;
  speedMps: number;
}

export interface OrbitTarget {
  lat: number;
  lng: number;
  radiusM: number;
  speedMps: number;
  altM: number;
  angleRad: number;
}

export interface DroneSnapshot {
  droneId: string;
  name: string;
  model: string;
  kind: DroneModelProfile['kind'];
  dock: DroneModelProfile['dock'];
  capabilities: string[];
  streams: CsiStreamDescriptor[];
  activeStreamId: string;
  flightMode: FlightMode;
  position: CsiDronePosition;
  speedMps: number;
  maxSpeedMps: number;
  climbRateMps: number;
  camera: CsiDroneCamera;
  batteryPct: number | null;
  fastDrainActive: boolean;
  tethered: boolean;
  mutedFields: string[];
  linkLost: boolean;
  linkLostRemainingMs: number;
  rthEtaSec: number | null;
  waypoint: WaypointTarget | null;
  orbit: OrbitTarget | null;
  telemetryFields: Record<string, TelemetryValue>;
}

const METERS_PER_DEG_LAT = 111_320;
const LOW_BATTERY_WARN_PCT = 25;
const AUTO_RTH_BATTERY_PCT = 20;

function metersPerDegLng(lat: number): number {
  return METERS_PER_DEG_LAT * Math.max(0.1, Math.cos((lat * Math.PI) / 180));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeHeading(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function movePointByBearing(
  lat: number,
  lng: number,
  bearingDegrees: number,
  distanceM: number,
): { lat: number; lng: number } {
  const rad = (bearingDegrees * Math.PI) / 180;
  const dNorthM = distanceM * Math.cos(rad);
  const dEastM = distanceM * Math.sin(rad);
  const nextLat = lat + dNorthM / METERS_PER_DEG_LAT;
  const nextLng = lng + dEastM / metersPerDegLng(nextLat);
  return { lat: nextLat, lng: nextLng };
}

export class SimulatedDrone {
  readonly profile: DroneModelProfile;
  readonly mutedFields = new Set<string>();

  private flightMode: FlightMode = 'docked';
  private position: CsiDronePosition;
  private speedMps = 0;
  private targetAltM = 0;
  private camera: CsiDroneCamera;
  private batteryPct: number | null;
  private fastDrainRatePctPerSec = 0;
  private batteryLowWarned = false;
  private autoRthTriggered = false;
  private waypoint: WaypointTarget | null = null;
  private orbit: OrbitTarget | null = null;
  private readonly scheduledFieldDrops: Array<{ fieldKey: string; afterSimMs: number }> = [];
  private extraFields: Record<string, TelemetryValue> = {};
  private linkLostUntilMs: number | null = null;
  private pendingLinkRestored = false;
  private lastKnownNowMs: number;
  private simTimeSec = 0;
  private queuedEvents: CsiDroneEvent[] = [];

  constructor(profile: DroneModelProfile, nowMs: number = Date.now()) {
    this.profile = profile;
    this.lastKnownNowMs = nowMs;
    this.position = {
      lat: profile.dock.lat,
      lng: profile.dock.lng,
      altM: profile.dock.altM,
      headingDeg: 0,
    };
    const defaultStreamId = profile.streams[0]?.streamId ?? 'rgb';
    this.camera = {
      streamId: defaultStreamId,
      gimbalPitchDeg: -30,
      gimbalYawDeg: 0,
      zoom: 1,
    };
    this.batteryPct = profile.hasBattery ? 96 : null;
  }

  get droneId(): string {
    return this.profile.droneId;
  }

  get activeStream(): CsiStreamDescriptor {
    return (
      this.profile.streams.find((stream) => stream.streamId === this.camera.streamId) ??
      this.profile.streams[0]!
    );
  }

  toRegisterMessage(messageId?: string): CsiDroneRegister {
    return {
      type: 'drone.register',
      ...(messageId !== undefined ? { messageId } : {}),
      droneId: this.profile.droneId,
      name: this.profile.name,
      model: this.profile.model,
      capabilities: [...this.profile.capabilities],
      streams: this.profile.streams.map((stream) => ({ ...stream })),
    };
  }

  isLinkLost(nowMs: number = this.lastKnownNowMs): boolean {
    return this.linkLostUntilMs !== null && nowMs < this.linkLostUntilMs;
  }

  takeOff(
    targetAltM: number = this.profile.defaultCruiseAltM,
    nowMs: number = this.lastKnownNowMs,
  ): void {
    if (this.batteryPct !== null && this.batteryPct <= 5) {
      return;
    }
    this.targetAltM = clamp(targetAltM, 5, this.profile.maxAltitudeM);
    this.waypoint = null;
    this.orbit = null;
    this.flightMode = 'taking_off';
    this.speedMps = 0;
    this.lastKnownNowMs = nowMs;
  }

  hover(nowMs: number = this.lastKnownNowMs): void {
    this.lastKnownNowMs = nowMs;
    if (this.flightMode === 'docked') return;
    this.waypoint = null;
    this.orbit = null;
    this.speedMps = 0;
    this.flightMode = 'hover';
  }

  goToWaypoint(
    lat: number,
    lng: number,
    altM?: number,
    nowMs: number = this.lastKnownNowMs,
    speedMps: number = this.profile.maxSpeedMps,
  ): void {
    this.lastKnownNowMs = nowMs;
    const clampedAlt = clamp(
      altM ?? Math.max(this.position.altM, this.profile.defaultCruiseAltM),
      5,
      this.profile.maxAltitudeM,
    );
    const bounded = this.clampTetherTarget(lat, lng);
    this.targetAltM = clampedAlt;
    this.orbit = null;
    this.waypoint = {
      lat: bounded.lat,
      lng: bounded.lng,
      altM: clampedAlt,
      speedMps: clamp(speedMps, 0.5, this.profile.maxSpeedMps),
    };
    if (this.flightMode === 'docked') {
      this.queuedEvents.push({
        type: 'drone.event',
        droneId: this.profile.droneId,
        capturedAt: nowMs,
        kind: 'took_off',
        severity: 'info',
        message: `${this.profile.name} took off toward waypoint`,
      });
    }
    this.flightMode = 'waypoint';
  }

  orbitPoint(
    lat: number,
    lng: number,
    radiusM: number = 35,
    speedMps: number = 8,
    altM?: number,
    nowMs: number = this.lastKnownNowMs,
  ): void {
    this.lastKnownNowMs = nowMs;
    const clampedRadius = clamp(radiusM, 5, this.profile.tethered ? 80 : 250);
    const clampedSpeed = clamp(speedMps, 1, this.profile.maxSpeedMps);
    const clampedAlt = clamp(
      altM ?? Math.max(this.position.altM, this.profile.defaultCruiseAltM),
      5,
      this.profile.maxAltitudeM,
    );
    const bounded = this.clampTetherTarget(lat, lng);
    const initialBearing = bearingDeg(
      { lat: bounded.lat, lng: bounded.lng },
      { lat: this.position.lat, lng: this.position.lng },
    );

    if (this.flightMode === 'docked') {
      this.queuedEvents.push({
        type: 'drone.event',
        droneId: this.profile.droneId,
        capturedAt: nowMs,
        kind: 'took_off',
        severity: 'info',
        message: `${this.profile.name} took off for orbit`,
      });
    }

    this.targetAltM = clampedAlt;
    this.waypoint = null;
    this.orbit = {
      lat: bounded.lat,
      lng: bounded.lng,
      radiusM: clampedRadius,
      speedMps: clampedSpeed,
      altM: clampedAlt,
      angleRad: (initialBearing * Math.PI) / 180,
    };
    this.flightMode = 'orbit';
  }

  returnToDock(reason: string = 'operator_command', nowMs: number = this.lastKnownNowMs): void {
    this.lastKnownNowMs = nowMs;
    if (this.flightMode === 'docked') return;
    this.waypoint = null;
    this.orbit = null;
    this.targetAltM = Math.max(15, this.position.altM);
    this.flightMode = 'rth';
    const etaSec = this.computeDockEtaSec();
    this.queuedEvents.push({
      type: 'drone.event',
      droneId: this.profile.droneId,
      capturedAt: nowMs,
      kind: 'rth_started',
      severity: reason === 'battery_20pct' ? 'warn' : 'info',
      message: `RTH started (${reason}) — ETA ${etaSec}s to ${this.profile.dock.name}`,
      data: {
        reason,
        etaSec,
        dockId: this.profile.dock.id,
        ...(this.batteryPct !== null ? { batteryPct: Math.round(this.batteryPct * 10) / 10 } : {}),
      },
    });
  }

  setGimbal(patch: {
    gimbalPitchDeg?: number;
    gimbalYawDeg?: number;
    zoom?: number;
    streamId?: string;
  }): void {
    if (patch.gimbalPitchDeg !== undefined) {
      this.camera.gimbalPitchDeg = clamp(patch.gimbalPitchDeg, -90, 30);
    }
    if (patch.gimbalYawDeg !== undefined) {
      this.camera.gimbalYawDeg = clamp(patch.gimbalYawDeg, -180, 180);
    }
    if (patch.zoom !== undefined) {
      this.camera.zoom = clamp(patch.zoom, 1, 20);
    }
    if (patch.streamId !== undefined) {
      const match = this.profile.streams.find((stream) => stream.streamId === patch.streamId);
      if (match) this.camera.streamId = match.streamId;
    }
  }

  toggleStream(kind?: 'rgb' | 'thermal'): string {
    if (kind) {
      const match = this.profile.streams.find((stream) => stream.kind === kind);
      if (match) {
        this.camera.streamId = match.streamId;
        return match.streamId;
      }
    }
    const idx = this.profile.streams.findIndex(
      (stream) => stream.streamId === this.camera.streamId,
    );
    const next = this.profile.streams[(idx + 1) % this.profile.streams.length]!;
    this.camera.streamId = next.streamId;
    return next.streamId;
  }

  setTelemetryField(key: string, value: TelemetryValue): void {
    this.extraFields = { ...this.extraFields, [key]: value };
  }

  setFieldMuted(fieldKey: string, muted: boolean): void {
    if (muted) {
      this.mutedFields.add(fieldKey);
    } else {
      this.mutedFields.delete(fieldKey);
    }
  }

  /** Stop including a telemetry field once simulated time reaches `afterMs`. */
  scheduleFieldDrop(fieldKey: string, afterMs: number): void {
    this.scheduledFieldDrops.push({ fieldKey, afterSimMs: Math.max(0, afterMs) });
    this.applyScheduledFieldDrops();
  }

  forceLinkLoss(durationMs: number, nowMs: number = this.lastKnownNowMs): void {
    this.lastKnownNowMs = nowMs;
    this.linkLostUntilMs = nowMs + Math.max(0, durationMs);
    this.pendingLinkRestored = true;
    this.queuedEvents.push({
      type: 'drone.event',
      droneId: this.profile.droneId,
      capturedAt: nowMs,
      kind: 'link_lost',
      severity: 'warning',
      message: `${this.profile.name} telemetry link lost`,
    });
  }

  setFastDrain(ratePctPerSec: number = 5): void {
    if (!this.profile.hasBattery) return;
    this.fastDrainRatePctPerSec = Math.max(0, ratePctPerSec);
  }

  recharge(): void {
    if (!this.profile.hasBattery) return;
    this.batteryPct = 100;
    this.fastDrainRatePctPerSec = 0;
    this.batteryLowWarned = false;
    this.autoRthTriggered = false;
  }

  step(
    dtSec: number,
    nowMs: number = this.lastKnownNowMs + Math.round(dtSec * 1_000),
  ): CsiDroneEvent[] {
    this.lastKnownNowMs = nowMs;
    if (dtSec <= 0) {
      return this.flushEventsIfConnected(nowMs);
    }

    this.simTimeSec += dtSec;
    this.applyScheduledFieldDrops();

    if (this.pendingLinkRestored && !this.isLinkLost(nowMs)) {
      this.linkLostUntilMs = null;
      this.pendingLinkRestored = false;
      this.queuedEvents.push({
        type: 'drone.event',
        droneId: this.profile.droneId,
        capturedAt: nowMs,
        kind: 'link_restored',
        severity: 'ok',
        message: `${this.profile.name} telemetry link restored`,
      });
    }

    this.stepKinematics(dtSec, nowMs);
    this.stepBattery(dtSec, nowMs);

    return this.flushEventsIfConnected(nowMs);
  }

  buildTelemetryMessage(nowMs: number = this.lastKnownNowMs): CsiDroneTelemetry | null {
    this.applyScheduledFieldDrops();
    if (this.isLinkLost(nowMs)) return null;
    return {
      type: 'drone.telemetry',
      droneId: this.profile.droneId,
      capturedAt: nowMs,
      position: { ...this.position },
      camera: { ...this.camera },
      fields: this.buildFilteredTelemetryFields(),
    };
  }

  getSnapshot(nowMs: number = this.lastKnownNowMs): DroneSnapshot {
    const linkLost = this.isLinkLost(nowMs);
    const remainingMs =
      linkLost && this.linkLostUntilMs !== null ? Math.max(0, this.linkLostUntilMs - nowMs) : 0;
    return {
      droneId: this.profile.droneId,
      name: this.profile.name,
      model: this.profile.model,
      kind: this.profile.kind,
      dock: this.profile.dock,
      capabilities: [...this.profile.capabilities],
      streams: this.profile.streams.map((stream) => ({ ...stream })),
      activeStreamId: this.camera.streamId,
      flightMode: this.flightMode,
      position: { ...this.position },
      speedMps: Math.round(this.speedMps * 100) / 100,
      maxSpeedMps: this.profile.maxSpeedMps,
      climbRateMps: this.profile.climbRateMps,
      camera: { ...this.camera },
      batteryPct: this.batteryPct !== null ? Math.round(this.batteryPct * 10) / 10 : null,
      fastDrainActive: this.fastDrainRatePctPerSec > 0,
      tethered: this.profile.tethered,
      mutedFields: Array.from(this.mutedFields),
      linkLost,
      linkLostRemainingMs: remainingMs,
      rthEtaSec:
        this.flightMode === 'rth' || this.flightMode === 'landing'
          ? this.computeDockEtaSec()
          : null,
      waypoint: this.waypoint ? { ...this.waypoint } : null,
      orbit: this.orbit ? { ...this.orbit } : null,
      telemetryFields: this.buildFilteredTelemetryFields(),
    };
  }

  computeDockEtaSec(): number {
    const distM = haversineMeters(this.position, this.profile.dock);
    const horizontalSec = distM / this.profile.maxSpeedMps;
    const verticalSec =
      Math.max(0, this.position.altM - this.profile.dock.altM) / this.profile.climbRateMps;
    return Math.max(1, Math.ceil(horizontalSec + verticalSec));
  }

  private flushEventsIfConnected(nowMs: number): CsiDroneEvent[] {
    if (this.isLinkLost(nowMs)) return [];
    const batch = this.queuedEvents;
    this.queuedEvents = [];
    return batch;
  }

  private clampTetherTarget(lat: number, lng: number): { lat: number; lng: number } {
    if (!this.profile.tethered) return { lat, lng };
    const maxHorizM = Math.max(
      20,
      Math.sqrt(Math.max(0, this.profile.maxAltitudeM ** 2 - 20 ** 2)),
    );
    const dist = haversineMeters(this.profile.dock, { lat, lng });
    if (dist <= maxHorizM) return { lat, lng };
    const bearing = bearingDeg(this.profile.dock, { lat, lng });
    return movePointByBearing(this.profile.dock.lat, this.profile.dock.lng, bearing, maxHorizM);
  }

  private stepAltitude(targetAltM: number, dtSec: number): void {
    const diff = targetAltM - this.position.altM;
    const maxStep = this.profile.climbRateMps * dtSec;
    if (Math.abs(diff) <= maxStep) {
      this.position.altM = targetAltM;
    } else {
      this.position.altM += Math.sign(diff) * maxStep;
    }
    this.position.altM = Math.round(this.position.altM * 100) / 100;
  }

  private stepKinematics(dtSec: number, nowMs: number): void {
    switch (this.flightMode) {
      case 'docked': {
        this.speedMps = 0;
        this.position.lat = this.profile.dock.lat;
        this.position.lng = this.profile.dock.lng;
        this.position.altM = this.profile.dock.altM;
        break;
      }

      case 'taking_off': {
        this.speedMps = 0;
        this.stepAltitude(this.targetAltM, dtSec);
        if (Math.abs(this.position.altM - this.targetAltM) < 0.05) {
          this.position.altM = this.targetAltM;
          this.flightMode = 'hover';
          this.queuedEvents.push({
            type: 'drone.event',
            droneId: this.profile.droneId,
            capturedAt: nowMs,
            kind: 'took_off',
            severity: 'info',
            message: `${this.profile.name} hovering at ${this.position.altM}m`,
          });
        }
        break;
      }

      case 'hover': {
        this.speedMps = 0;
        if (this.position.altM < 1) {
          this.stepAltitude(this.profile.defaultCruiseAltM, dtSec);
        }
        break;
      }

      case 'waypoint': {
        const target = this.waypoint;
        if (!target) {
          this.flightMode = 'hover';
          this.speedMps = 0;
          break;
        }
        this.stepAltitude(target.altM, dtSec);
        const dist = haversineMeters(this.position, target);
        const cruiseMps = target.speedMps;
        const stepM = Math.min(dist, cruiseMps * dtSec);
        if (dist <= 1.5 || stepM >= dist) {
          this.position.lat = target.lat;
          this.position.lng = target.lng;
          this.speedMps = 0;
          this.waypoint = null;
          this.flightMode = 'hover';
        } else {
          const bearing = bearingDeg(this.position, target);
          const next = movePointByBearing(this.position.lat, this.position.lng, bearing, stepM);
          this.position.lat = next.lat;
          this.position.lng = next.lng;
          this.position.headingDeg = normalizeHeading(bearing);
          this.speedMps = cruiseMps;
        }
        break;
      }

      case 'orbit': {
        const orbit = this.orbit;
        if (!orbit) {
          this.flightMode = 'hover';
          this.speedMps = 0;
          break;
        }
        this.stepAltitude(orbit.altM, dtSec);
        const perimeterPoint = movePointByBearing(
          orbit.lat,
          orbit.lng,
          (orbit.angleRad * 180) / Math.PI,
          orbit.radiusM,
        );
        const distToCircle = haversineMeters(this.position, perimeterPoint);
        const approachSpeed = Math.min(this.profile.maxSpeedMps, Math.max(orbit.speedMps, 10));
        if (distToCircle > 3) {
          const bearing = bearingDeg(this.position, perimeterPoint);
          const stepM = Math.min(distToCircle, approachSpeed * dtSec);
          const next = movePointByBearing(this.position.lat, this.position.lng, bearing, stepM);
          this.position.lat = next.lat;
          this.position.lng = next.lng;
          this.position.headingDeg = normalizeHeading(bearing);
          this.speedMps = approachSpeed;
        } else {
          const angularRate = orbit.speedMps / orbit.radiusM;
          orbit.angleRad += angularRate * dtSec;
          const next = movePointByBearing(
            orbit.lat,
            orbit.lng,
            (orbit.angleRad * 180) / Math.PI,
            orbit.radiusM,
          );
          this.position.lat = next.lat;
          this.position.lng = next.lng;
          this.position.headingDeg = normalizeHeading((orbit.angleRad * 180) / Math.PI + 90);
          this.speedMps = orbit.speedMps;
        }
        break;
      }

      case 'rth': {
        const dock = this.profile.dock;
        const dist = haversineMeters(this.position, dock);
        const stepM = Math.min(dist, this.profile.maxSpeedMps * dtSec);
        if (dist <= 1.5 || stepM >= dist) {
          this.position.lat = dock.lat;
          this.position.lng = dock.lng;
          this.speedMps = 0;
          this.flightMode = 'landing';
        } else {
          const bearing = bearingDeg(this.position, dock);
          const next = movePointByBearing(this.position.lat, this.position.lng, bearing, stepM);
          this.position.lat = next.lat;
          this.position.lng = next.lng;
          this.position.headingDeg = normalizeHeading(bearing);
          this.speedMps = this.profile.maxSpeedMps;
        }
        break;
      }

      case 'landing': {
        this.speedMps = 0;
        this.stepAltitude(this.profile.dock.altM, dtSec);
        if (this.position.altM <= this.profile.dock.altM + 0.05) {
          this.position.altM = this.profile.dock.altM;
          this.flightMode = 'docked';
          this.fastDrainRatePctPerSec = 0;
          this.queuedEvents.push({
            type: 'drone.event',
            droneId: this.profile.droneId,
            capturedAt: nowMs,
            kind: 'landed',
            severity: 'info',
            message: `${this.profile.name} landed on ${this.profile.dock.name}`,
            data: { dockId: this.profile.dock.id },
          });
        }
        break;
      }
    }
  }

  private stepBattery(dtSec: number, nowMs: number): void {
    if (!this.profile.hasBattery || this.batteryPct === null) return;

    let drainRate = 0;
    if (this.fastDrainRatePctPerSec > 0 && this.flightMode !== 'docked') {
      drainRate = this.fastDrainRatePctPerSec;
    } else if (this.fastDrainRatePctPerSec > 0) {
      drainRate = this.fastDrainRatePctPerSec;
    } else {
      switch (this.flightMode) {
        case 'docked':
          drainRate = 0;
          break;
        case 'hover':
          drainRate = 0.25;
          break;
        case 'taking_off':
        case 'landing':
          drainRate = 0.4;
          break;
        case 'waypoint':
        case 'orbit':
        case 'rth':
          drainRate = 0.35 + 0.015 * this.speedMps;
          break;
      }
    }

    this.batteryPct = clamp(this.batteryPct - drainRate * dtSec, 0, 100);

    if (this.batteryPct > LOW_BATTERY_WARN_PCT + 1) {
      this.batteryLowWarned = false;
      this.autoRthTriggered = false;
    }

    if (!this.batteryLowWarned && this.batteryPct <= LOW_BATTERY_WARN_PCT) {
      this.batteryLowWarned = true;
      this.queuedEvents.push({
        type: 'drone.event',
        droneId: this.profile.droneId,
        capturedAt: nowMs,
        kind: 'battery_low',
        severity: 'warn',
        message: `${this.profile.name} battery low (${Math.round(this.batteryPct)}%)`,
        data: { batteryPct: Math.round(this.batteryPct * 10) / 10 },
      });
    }

    if (
      !this.autoRthTriggered &&
      this.batteryPct <= AUTO_RTH_BATTERY_PCT &&
      this.flightMode !== 'docked' &&
      this.flightMode !== 'rth' &&
      this.flightMode !== 'landing'
    ) {
      this.autoRthTriggered = true;
      this.returnToDock('battery_20pct', nowMs);
    }
  }

  private applyScheduledFieldDrops(): void {
    const simMs = this.simTimeSec * 1_000;
    for (const drop of this.scheduledFieldDrops) {
      if (simMs >= drop.afterSimMs) this.mutedFields.add(drop.fieldKey);
    }
  }

  private buildAllTelemetryFields(): Record<string, TelemetryValue> {
    const distanceHomeM = Math.round(haversineMeters(this.position, this.profile.dock) * 10) / 10;
    const windMps = Math.round((4.2 + Math.sin(this.simTimeSec * 0.4) * 1.4) * 10) / 10;

    switch (this.profile.kind) {
      case 'm30t': {
        const pct = Math.round((this.batteryPct ?? 0) * 10) / 10;
        return {
          battery_pct: {
            value: pct,
            unit: '%',
            label: 'Battery',
            severity: pct <= 20 ? 'critical' : pct <= 25 ? 'warn' : 'ok',
          },
          flight_mode: {
            value: this.flightMode,
            label: 'Flight mode',
          },
          wind_mps: {
            value: windMps,
            unit: 'm/s',
            label: 'Wind',
            severity: windMps > 8 ? 'warn' : 'ok',
          },
          signal_quality: {
            value: distanceHomeM < 300 ? 96 : 84,
            unit: '%',
            label: 'Signal quality',
            severity: 'ok',
          },
          rtk_fix: {
            value: 'FIXED',
            label: 'RTK fix',
            severity: 'ok',
          },
          distance_to_home_m: {
            value: distanceHomeM,
            unit: 'm',
            label: 'Distance to dock',
          },
        };
      }

      case 'm3td': {
        const pct = Math.round((this.batteryPct ?? 0) * 10) / 10;
        const voltage = Math.round((21.0 + (pct / 100) * 4.2) * 100) / 100;
        const linkDbm = Math.round(-58 - Math.min(28, distanceHomeM * 0.04));
        return {
          battery_pct: {
            value: pct,
            unit: '%',
            label: 'Battery',
            severity: pct <= 20 ? 'critical' : pct <= 25 ? 'warn' : 'ok',
          },
          battery_voltage_v: {
            value: voltage,
            unit: 'V',
            label: 'Battery voltage',
            severity: voltage < 22 ? 'warn' : 'ok',
          },
          satellites: {
            value: 17,
            label: 'Satellites',
            severity: 'ok',
          },
          link_dbm: {
            value: linkDbm,
            unit: 'dBm',
            label: 'Link RSSI',
            severity: linkDbm < -85 ? 'warn' : 'ok',
          },
          ambient_temp_c: {
            value: Math.round((24.5 + Math.cos(this.simTimeSec * 0.15) * 0.6) * 10) / 10,
            unit: 'C',
            label: 'Ambient temp',
          },
        };
      }

      case 'tether_t1': {
        const tensionN =
          this.flightMode === 'docked'
            ? 2.0
            : Math.round((18.5 + this.position.altM * 0.18 + this.speedMps * 0.4) * 10) / 10;
        return {
          tether_tension_n: {
            value: tensionN,
            unit: 'N',
            label: 'Tether tension',
            severity: tensionN > 45 ? 'warn' : 'ok',
          },
          power_source: {
            value: 'tether_ac',
            label: 'Power source',
            severity: 'ok',
          },
          altitude_limit_m: {
            value: this.profile.maxAltitudeM,
            unit: 'm',
            label: 'Altitude limit',
          },
        };
      }
    }
  }

  private buildFilteredTelemetryFields(): Record<string, TelemetryValue> {
    const all = { ...this.buildAllTelemetryFields(), ...this.extraFields };
    if (this.mutedFields.size === 0) return all;
    const filtered: Record<string, TelemetryValue> = {};
    for (const [key, value] of Object.entries(all)) {
      if (!this.mutedFields.has(key)) {
        filtered[key] = value;
      }
    }
    return filtered;
  }
}
