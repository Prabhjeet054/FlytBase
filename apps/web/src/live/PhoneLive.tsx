import {
  describePhotoPlace,
  encodeCsiVideoFrame,
  nearestSiteFeature,
  type LiveShareState,
} from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getSite } from '../api';
import { Icon } from '../components/Icon';
import { useVideoBitmap } from '../components/useVideoBitmap';
import { VideoFrameContainer } from '../components/VideoFrameOverlay';
import { serverNow, useRealtimeStore, type RealtimeClient } from '../realtime';
import {
  LIVE_BATTERY_STOP,
  LIVE_BATTERY_WARN,
  LIVE_FRAME,
  LIVE_MAX_MS,
  LIVE_TIER_INTERVAL_MS,
  liveTier,
  measuredFps,
  type LiveTier,
} from './liveTier';

const PHONE_STREAM_ID = 'phone';

type BatteryLike = { level: number; addEventListener?: (type: string, listener: () => void) => void };

function frameBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) return resolve(null);
        void blob.arrayBuffer().then((buffer) => resolve(new Uint8Array(buffer)));
      },
      'image/jpeg',
      LIVE_FRAME.quality,
    );
  });
}

export interface PhoneLiveSender {
  shareId: string | null;
  tier: LiveTier;
  sentFps: number;
  error: string | null;
  start: (requestId?: string) => Promise<void>;
  stop: (reason?: 'stopped' | 'low_battery' | 'time_limit') => void;
  videoRef: React.RefObject<HTMLVideoElement>;
}

/**
 * The sharing phone: camera → 480p JPEG frames → the socket, paced by the link.
 * One frame is in flight at a time, so a weak link sends fewer frames rather
 * than queueing old ones.
 */
export function usePhoneLiveSender(input: {
  getClient: () => RealtimeClient | null;
  selfParticipantId?: string;
  onNotice: (text: string) => void;
}): PhoneLiveSender {
  const { getClient, selfParticipantId, onNotice } = input;
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const shareRef = useRef<string | null>(null);
  const [shareId, setShareId] = useState<string | null>(null);
  const [tier, setTier] = useState<LiveTier>('good');
  const [sentFps, setSentFps] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const liveShares = useRealtimeStore((state) => state.incidentState.liveShares);
  const sharesRef = useRef(liveShares);
  sharesRef.current = liveShares;
  const share = shareId ? liveShares[shareId] : undefined;

  const release = useCallback(() => {
    shareRef.current = null;
    setShareId(null);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const stop = useCallback(
    (reason: 'stopped' | 'low_battery' | 'time_limit' = 'stopped') => {
      const id = shareRef.current;
      release();
      if (id) void getClient()?.sendCommand('live_share.stop', { shareId: id, reason });
    },
    [getClient, release],
  );

  // The server ended it (time limit, left): let go of the camera.
  useEffect(() => {
    if (share?.status === 'stopped') {
      release();
      onNotice(share.stopReason === 'time_limit' ? 'Live view ended after 10 minutes.' : 'Live view ended.');
    }
  }, [share?.status, share?.stopReason, release, onNotice]);

  useEffect(() => () => release(), [release]);

  const start = useCallback(
    async (requestId?: string) => {
      const client = getClient();
      if (!client || !selfParticipantId || shareRef.current) return;
      setError(null);
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', height: { ideal: LIVE_FRAME.height } },
          audio: false,
        });
      } catch {
        setError('Camera not available. Allow camera access to go live.');
        return;
      }
      streamRef.current = stream;
      const id = crypto.randomUUID();
      shareRef.current = id;
      setShareId(id);
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => undefined);
      }
      await client.sendCommand('live_share.start', {
        shareId: id,
        source: 'phone',
        ...(requestId ? { requestId } : {}),
      });
      // The share is live once the server has logged it.
      const confirmedBy = Date.now() + 15_000;
      while (
        shareRef.current === id &&
        !sharesRef.current[id] &&
        Date.now() < confirmedBy
      ) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      if (!sharesRef.current[id]) {
        release();
        setError('Could not start the live view. Check your signal and try again.');
        return;
      }

      const canvas = document.createElement('canvas');
      const acks: number[] = [];
      const sent: number[] = [];
      const startedAt = Date.now();
      let frameNo = 0;
      while (shareRef.current === id) {
        if (Date.now() - startedAt >= LIVE_MAX_MS) {
          stop('time_limit');
          break;
        }
        const loopStart = Date.now();
        const source = videoRef.current;
        if (source && source.videoWidth > 0) {
          const scale = Math.min(1, LIVE_FRAME.height / source.videoHeight);
          canvas.width = Math.round(source.videoWidth * scale);
          canvas.height = Math.round(source.videoHeight * scale);
          canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height);
          const jpeg = await frameBytes(canvas);
          if (jpeg && shareRef.current === id) {
            const frame = encodeCsiVideoFrame(
              {
                droneId: selfParticipantId,
                streamId: PHONE_STREAM_ID,
                frameNo: frameNo++,
                capturedAt: Math.round(serverNow()),
                width: canvas.width,
                height: canvas.height,
                mime: 'image/jpeg',
              },
              jpeg,
            );
            const result = await client.sendLiveFrame(frame);
            acks.push(result.ok ? result.ackMs : 5_000);
            if (acks.length > 8) acks.shift();
            if (result.ok) sent.push(Date.now());
            if (
              result.code === 'not_sharing' &&
              sharesRef.current[id]?.status === 'stopped'
            ) {
              break;
            }
          }
        }
        const next = liveTier(client.quality, acks);
        setTier(next);
        setSentFps(measuredFps(sent, Date.now()));
        const wait = LIVE_TIER_INTERVAL_MS[next] - (Date.now() - loopStart);
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      }
    },
    [getClient, selfParticipantId, release, stop],
  );

  // Battery: warn under 20 %, stop under 15 %.
  useEffect(() => {
    if (!shareId) return;
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
    if (!nav.getBattery) return;
    let warned = false;
    let cancelled = false;
    const check = (battery: BatteryLike) => {
      if (cancelled) return;
      const percent = Math.round(battery.level * 100);
      if (percent < LIVE_BATTERY_STOP) {
        onNotice(`Battery at ${percent}% — live view stopped to save power.`);
        stop('low_battery');
      } else if (percent < LIVE_BATTERY_WARN && !warned) {
        warned = true;
        onNotice(`Battery at ${percent}%. Live view stops at ${LIVE_BATTERY_STOP}%.`);
      }
    };
    void nav.getBattery().then((battery) => {
      check(battery);
      battery.addEventListener?.('levelchange', () => check(battery));
    });
    return () => {
      cancelled = true;
    };
  }, [shareId, onNotice, stop]);

  return { shareId, tier, sentFps, error, start, stop, videoRef };
}

/** The sharer's own strip: preview, rate and Stop. */
export function PhoneLiveSenderBar({ sender }: { sender: PhoneLiveSender }) {
  return (
    <div className={`phone-live-bar ${sender.shareId ? '' : 'phone-live-bar-idle'}`} data-live-sender={sender.shareId ? 'on' : 'off'}>
      <video ref={sender.videoRef} muted playsInline className="phone-live-preview" />
      {sender.shareId && (
        <>
          <span className="phone-live-badge">
            <span className="live-dot" /> LIVE
          </span>
          <small data-live-tier={sender.tier}>
            {sender.tier === 'bad' ? 'Weak signal — a still every 4 s' : `${sender.sentFps} fps`}
          </small>
          <button type="button" className="button button-danger" onClick={() => sender.stop()}>
            Stop live view
          </button>
        </>
      )}
      {sender.error && (
        <p className="form-error" role="alert">
          {sender.error}
        </p>
      )}
    </div>
  );
}

/** "Can you show me?" — a big Accept / Decline for the person asked. */
export function LiveRequestPrompt({
  selfParticipantId,
  onAccept,
  onDecline,
}: {
  selfParticipantId?: string;
  onAccept: (requestId: string) => void;
  onDecline: (requestId: string) => void;
}) {
  const requests = useRealtimeStore((state) => state.incidentState.liveShareRequests);
  const participants = useRealtimeStore((state) => state.incidentState.participants);
  const [handled, setHandled] = useState<string[]>([]);
  const pending = Object.values(requests)
    .filter(
      (request) =>
        request.participantId === selfParticipantId &&
        request.status === 'pending' &&
        !handled.includes(request.requestId),
    )
    .sort((left, right) => right.requestedAt - left.requestedAt)[0];
  if (!pending) return null;
  const from = participants[pending.requestedBy]?.displayName ?? 'Command';
  return (
    <div className="live-request" role="alertdialog" aria-label="Live view request" aria-modal="true">
      <div className="live-request-card">
        <Icon name="camera" size={32} />
        <h2>{from} asks: can you show me?</h2>
        <p>Your camera goes live to the incident until you stop it (10 minutes at most).</p>
        <button
          type="button"
          className="button button-primary live-request-accept"
          onClick={() => {
            setHandled((current) => [...current, pending.requestId]);
            onAccept(pending.requestId);
          }}
        >
          Accept — go live
        </button>
        <button
          type="button"
          className="button button-secondary"
          onClick={() => {
            setHandled((current) => [...current, pending.requestId]);
            onDecline(pending.requestId);
          }}
        >
          Decline
        </button>
      </div>
    </div>
  );
}

function useSharePlace(incidentId: string, siteId: string | undefined, sessionToken: string | null, participantId: string) {
  const position = useRealtimeStore((state) => state.incidentState.participants[participantId]?.position);
  const site = useQuery({
    queryKey: ['site', siteId, incidentId],
    queryFn: () => getSite(siteId ?? '', incidentId, sessionToken),
    enabled: Boolean(siteId),
    staleTime: 300_000,
    retry: false,
  });
  if (!position || !site.data) return null;
  const nearest = nearestSiteFeature(site.data.features, position);
  return nearest ? describePhotoPlace(nearest) : null;
}

function shareTitle(name: string, place: string | null) {
  return `LIVE from ${name}${place ? ` (${place})` : ''}`;
}

/** Feed cards for live phone views by others. */
export function LiveShareFeedCards({
  incidentId,
  siteId,
  sessionToken,
  selfParticipantId,
  onOpen,
}: {
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  selfParticipantId?: string;
  onOpen: (shareId: string) => void;
}) {
  const shares = useRealtimeStore((state) => state.incidentState.liveShares);
  const active = Object.values(shares).filter(
    (share) => share.source === 'phone' && share.status === 'active' && share.participantId !== selfParticipantId,
  );
  return (
    <>
      {active.map((share) => (
        <LiveShareCard
          key={share.shareId}
          share={share}
          incidentId={incidentId}
          {...(siteId ? { siteId } : {})}
          sessionToken={sessionToken}
          onOpen={() => onOpen(share.shareId)}
        />
      ))}
    </>
  );
}

function LiveShareCard({
  share,
  incidentId,
  siteId,
  sessionToken,
  onOpen,
}: {
  share: LiveShareState;
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  onOpen: () => void;
}) {
  const name = useRealtimeStore(
    (state) => state.incidentState.participants[share.participantId]?.displayName ?? 'Someone',
  );
  const place = useSharePlace(incidentId, siteId, sessionToken, share.participantId);
  return (
    <button type="button" className="feed-row live-share-card" data-live-share={share.shareId} onClick={onOpen}>
      <span className="phone-live-badge">
        <span className="live-dot" /> LIVE
      </span>
      <strong>{shareTitle(name, place)}</strong>
      <small>Tap to watch</small>
    </button>
  );
}

/** Viewer for a phone live view: same frame container and freshness overlay as drones. */
export function PhoneLiveViewer({
  shareId,
  incidentId,
  siteId,
  sessionToken,
  onClose,
}: {
  shareId: string;
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  onClose: () => void;
}) {
  const share = useRealtimeStore((state) => state.incidentState.liveShares[shareId]);
  const participantId = share?.participantId ?? '';
  const frame = useRealtimeStore((state) => state.videoFramesByDrone[participantId]);
  const name = useRealtimeStore(
    (state) => state.incidentState.participants[participantId]?.displayName ?? 'Someone',
  );
  const place = useSharePlace(incidentId, siteId, sessionToken, participantId);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const ended = !share || share.status === 'stopped';
  // Frames from before this share started belong to an earlier one.
  const current = frame && share && frame.receivedAt >= share.recordedAt - 1_000 ? frame : undefined;
  const { canvasRef, imageSrc } = useVideoBitmap(ended ? undefined : current?.data);
  const fps = current ? measuredFps(current.recentArrivalTimes, now) : 0;
  return (
    <section
      className="phone-live-viewer"
      role="dialog"
      aria-label={`Live view from ${name}`}
      data-live-viewer={ended ? 'ended' : 'live'}
    >
      <header className="annotation-composer-head">
        <h3>{shareTitle(name, place)}</h3>
        <button type="button" className="text-button" onClick={onClose}>
          Close
        </button>
      </header>
      <VideoFrameContainer
        {...(ended
          ? { state: 'disconnected' as const, ageMs: null }
          : { sample: current ? { capturedAt: current.capturedAt, receivedAt: current.receivedAt } : null })}
      >
        {ended ? (
          <div className="phone-live-ended" data-live-ended>
            Live view ended
            {share?.stopReason === 'disconnected' ? ' — the phone disconnected' : ''}
            {share?.stopReason === 'time_limit' ? ' after 10 minutes' : ''}
          </div>
        ) : (
          <>
            <canvas ref={canvasRef} className="drone-video-frame-img" aria-label={`${name} live view`} />
            {imageSrc && <img src={imageSrc} alt="" className="drone-video-frame-img" />}
          </>
        )}
      </VideoFrameContainer>
      <footer className="phone-live-meta" data-frame-received={current?.receivedAt ?? ''}>
        {!ended && (
          <span className="phone-live-badge" data-live-fps={fps}>
            <span className="live-dot" /> {fps >= 1 ? `${fps} fps` : current ? 'Still every few seconds' : 'Waiting for video'}
          </span>
        )}
        <small>{current ? `${current.frameCount} frames` : ''}</small>
      </footer>
    </section>
  );
}
