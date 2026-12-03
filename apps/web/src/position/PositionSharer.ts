import {
  POSITION_SHARING,
  decidePositionSend,
  headingFromOrientation,
  type PositionSendReason,
  type SentFix,
} from '@lir/shared';

export type SharingMode = 'off' | 'gps' | 'manual';

export interface SharingStatus {
  mode: SharingMode;
  /** Server-clock time of the last sample handed to the outbox. */
  lastSentAt: number | null;
  lastReason: PositionSendReason | null;
  intervalMs: number;
  queuedOffline: boolean;
  permission: 'unknown' | 'granted' | 'denied' | 'unavailable';
  manualAt: number | null;
  sentCount: number;
  /** After a MAYDAY: GPS at the fastest rate, whatever the network or movement. */
  emergency?: boolean;
}

export interface PositionSamplePayload {
  lat: number;
  lng: number;
  accuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
  source: 'gps' | 'manual';
  capturedAt: number;
  queued?: boolean;
}

export interface PositionSharerDeps {
  send: (payload: PositionSamplePayload) => Promise<unknown>;
  isOnline: () => boolean;
  networkBad: () => boolean;
  /** Server time (device clock corrected with the sync offset). */
  serverNow: () => number;
  /** Device clock, used to convert geolocation timestamps. */
  deviceNow?: () => number;
  onStatus?: (status: SharingStatus) => void;
  /** Called when the page is hidden so the server hears "visibility hidden". */
  onHidden?: () => void;
  geolocation?: Geolocation | null;
  win?: Window | null;
  doc?: Document | null;
  tickMs?: number;
}

interface Fix {
  lat: number;
  lng: number;
  accuracyM?: number;
  headingDeg?: number;
  speedMps?: number;
  /** Server-clock capture time. */
  capturedAt: number;
}

const VISIBLE_FIX_TIMEOUT_MS = 1_500;
const MOVING_SPEED_MPS = 0.5;

/**
 * Shares this participant's position with the incident at an adaptive rate.
 * Owns the geolocation watch, a 1 s decision tick, compass heading, and
 * page-visibility handling. All network work goes through `send`.
 */
export class PositionSharer {
  private readonly deps: Required<
    Pick<PositionSharerDeps, 'deviceNow' | 'tickMs'>
  > &
    PositionSharerDeps;
  private status: SharingStatus = {
    mode: 'off',
    lastSentAt: null,
    lastReason: null,
    intervalMs: POSITION_SHARING.movingIntervalMs,
    queuedOffline: false,
    permission: 'unknown',
    manualAt: null,
    sentCount: 0,
  };
  private watchId: number | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private latestFix: Fix | null = null;
  private lastSent: SentFix | null = null;
  private orientationHeading: number | undefined;
  private watchHealthy = false;
  private visibilityListener: (() => void) | null = null;
  private orientationListener: ((event: Event) => void) | null = null;
  private disposed = false;

  constructor(deps: PositionSharerDeps) {
    this.deps = {
      deviceNow: () => Date.now(),
      tickMs: 1_000,
      ...deps,
    };
  }

  get current(): SharingStatus {
    return this.status;
  }

  /** Start sharing GPS. Call from a user gesture so iOS can ask for compass access. */
  startGps(): void {
    if (this.disposed) return;
    const geolocation = this.geolocation();
    if (!geolocation) {
      this.update({ permission: 'unavailable', mode: 'off' });
      return;
    }
    this.requestOrientationPermission();
    this.stopWatch();
    this.lastSent = null;
    this.update({ mode: 'gps', manualAt: null });
    this.watchId = geolocation.watchPosition(
      (position) => this.handlePosition(position),
      (error) => this.handleError(error),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    );
    this.tickTimer = setInterval(() => this.tick(), this.deps.tickMs);
    this.attachListeners();
  }

  /** MAYDAY: share GPS at the fastest rate until stopped, and send a fix now. */
  startEmergency(): void {
    if (this.status.mode !== 'gps') this.startGps();
    this.update({ emergency: true, intervalMs: POSITION_SHARING.movingIntervalMs });
    this.refreshNow();
  }

  /** Stop sharing. Nothing else is sent until GPS or a manual position is chosen again. */
  stop(): void {
    this.stopWatch();
    this.latestFix = null;
    this.lastSent = null;
    this.update({ mode: 'off', emergency: false });
  }

  /** "I am here": a hand-placed position. GPS stops so it does not overwrite the choice. */
  async setManual(point: { lat: number; lng: number }): Promise<void> {
    this.stopWatch();
    this.latestFix = null;
    this.lastSent = null;
    const capturedAt = Math.round(this.deps.serverNow());
    this.update({ mode: 'manual', manualAt: capturedAt });
    await this.dispatch(
      { lat: point.lat, lng: point.lng, source: 'manual', capturedAt },
      'first',
    );
  }

  dispose(): void {
    this.stopWatch();
    this.disposed = true;
  }

  /** Visible again after being backgrounded: get a fresh fix and send it at once. */
  refreshNow(): void {
    if (this.status.mode !== 'gps') return;
    const geolocation = this.geolocation();
    if (!geolocation) return;
    geolocation.getCurrentPosition(
      (position) => this.handlePosition(position, true),
      () => {
        if (this.latestFix) void this.sendFix(this.latestFix, 'first');
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: VISIBLE_FIX_TIMEOUT_MS },
    );
  }

  private handlePosition(position: GeolocationPosition, force = false): void {
    if (this.status.mode !== 'gps') return;
    this.watchHealthy = true;
    const coords = position.coords;
    const speed =
      coords.speed !== null && Number.isFinite(coords.speed) ? Math.max(0, coords.speed) : undefined;
    const gpsHeading =
      coords.heading !== null && Number.isFinite(coords.heading) && (speed ?? 0) > MOVING_SPEED_MPS
        ? coords.heading
        : undefined;
    const offsetMs = this.deps.serverNow() - this.deps.deviceNow();
    const capturedAt = Math.round(
      Math.min(this.deps.serverNow(), (position.timestamp || this.deps.deviceNow()) + offsetMs),
    );
    const headingDeg = gpsHeading ?? this.orientationHeading;
    this.latestFix = {
      lat: coords.latitude,
      lng: coords.longitude,
      ...(Number.isFinite(coords.accuracy) ? { accuracyM: Math.max(0, coords.accuracy) } : {}),
      ...(headingDeg !== undefined ? { headingDeg: headingDeg % 360 } : {}),
      ...(speed !== undefined ? { speedMps: speed } : {}),
      capturedAt,
    };
    this.update({ permission: 'granted' });
    if (force) {
      void this.sendFix(this.latestFix, 'first');
      return;
    }
    this.evaluate();
  }

  private handleError(error: GeolocationPositionError): void {
    if (error.code === error.PERMISSION_DENIED) {
      this.stopWatch();
      this.update({ permission: 'denied', mode: 'off' });
      return;
    }
    // Timeouts and unavailable fixes are transient; keep the watch running.
    this.watchHealthy = false;
  }

  private tick(): void {
    if (this.status.mode !== 'gps' || !this.latestFix) return;
    this.evaluate();
  }

  private evaluate(): void {
    const fix = this.latestFix;
    if (!fix) return;
    const now = Math.round(this.deps.serverNow());
    if (this.status.emergency) {
      if (!this.lastSent || now - this.lastSent.sentAt >= POSITION_SHARING.movingIntervalMs) {
        void this.sendFix(this.watchHealthy ? { ...fix, capturedAt: now } : fix, 'moving');
      }
      return;
    }
    const decision = decidePositionSend({
      last: this.lastSent,
      fix,
      now,
      networkBad: this.deps.networkBad(),
    });
    if (decision.intervalMs !== this.status.intervalMs) {
      this.update({ intervalMs: decision.intervalMs });
    }
    if (!decision.send) return;
    // A still phone keeps the same fix; while the watch is healthy that fix is
    // still true now, so it is re-stamped instead of ageing into "stale".
    const stamped =
      decision.reason === 'still' && this.watchHealthy ? { ...fix, capturedAt: now } : fix;
    void this.sendFix(stamped, decision.reason);
  }

  private async sendFix(fix: Fix, reason: PositionSendReason): Promise<void> {
    await this.dispatch({ ...fix, source: 'gps' }, reason);
  }

  private async dispatch(
    payload: Omit<PositionSamplePayload, 'queued'>,
    reason: PositionSendReason,
  ): Promise<void> {
    const now = Math.round(this.deps.serverNow());
    this.lastSent = { lat: payload.lat, lng: payload.lng, sentAt: now };
    const queued = !this.deps.isOnline();
    this.update({
      lastSentAt: now,
      lastReason: reason,
      queuedOffline: queued,
      sentCount: this.status.sentCount + 1,
    });
    // The clock offset is fractional; the log stores whole milliseconds.
    const capturedAt = Math.min(now, Math.round(payload.capturedAt));
    await this.deps.send({ ...payload, capturedAt, ...(queued ? { queued: true } : {}) });
  }

  private attachListeners(): void {
    const doc = this.doc();
    if (doc && !this.visibilityListener) {
      this.visibilityListener = () => {
        if (doc.visibilityState === 'hidden') {
          this.deps.onHidden?.();
        } else {
          this.refreshNow();
        }
      };
      doc.addEventListener('visibilitychange', this.visibilityListener);
    }
    const win = this.win();
    if (win && !this.orientationListener) {
      this.orientationListener = (event: Event) => {
        const reading = event as DeviceOrientationEvent & { webkitCompassHeading?: number };
        const heading = headingFromOrientation({
          webkitCompassHeading: reading.webkitCompassHeading ?? null,
          alpha: reading.alpha,
          absolute: event.type === 'deviceorientationabsolute' || reading.absolute,
        });
        if (heading !== undefined) this.orientationHeading = heading;
      };
      win.addEventListener('deviceorientationabsolute', this.orientationListener);
      win.addEventListener('deviceorientation', this.orientationListener);
    }
  }

  private detachListeners(): void {
    const doc = this.doc();
    if (doc && this.visibilityListener) {
      doc.removeEventListener('visibilitychange', this.visibilityListener);
    }
    this.visibilityListener = null;
    const win = this.win();
    if (win && this.orientationListener) {
      win.removeEventListener('deviceorientationabsolute', this.orientationListener);
      win.removeEventListener('deviceorientation', this.orientationListener);
    }
    this.orientationListener = null;
  }

  private requestOrientationPermission(): void {
    const ctor = (this.win() as (Window & { DeviceOrientationEvent?: unknown }) | null)
      ?.DeviceOrientationEvent as { requestPermission?: () => Promise<string> } | undefined;
    if (typeof ctor?.requestPermission === 'function') {
      void ctor.requestPermission().catch(() => undefined);
    }
  }

  private stopWatch(): void {
    const geolocation = this.geolocation();
    if (this.watchId !== null && geolocation) geolocation.clearWatch(this.watchId);
    this.watchId = null;
    if (this.tickTimer !== null) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.watchHealthy = false;
    this.detachListeners();
  }

  private update(patch: Partial<SharingStatus>): void {
    this.status = { ...this.status, ...patch };
    this.deps.onStatus?.(this.status);
  }

  private geolocation(): Geolocation | null {
    if (this.deps.geolocation !== undefined) return this.deps.geolocation;
    return typeof navigator !== 'undefined' && navigator.geolocation ? navigator.geolocation : null;
  }

  private win(): Window | null {
    if (this.deps.win !== undefined) return this.deps.win;
    return typeof window !== 'undefined' ? window : null;
  }

  private doc(): Document | null {
    if (this.deps.doc !== undefined) return this.deps.doc;
    return typeof document !== 'undefined' ? document : null;
  }
}
