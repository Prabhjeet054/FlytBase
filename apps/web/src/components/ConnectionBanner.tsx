import { useViewerOffline } from '../hooks/useFreshness';
import { useRealtimeStore } from '../realtime';
import { FreshnessBadge } from './FreshnessBadge';
import { Icon } from './Icon';

function formatClockHHMM(timestampMs: number): string {
  return new Date(timestampMs).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function ConnectionBanner() {
  const connectionState = useRealtimeStore((state) => state.connectionState);
  const connectionTouched = useRealtimeStore((state) => state.connectionTouched);
  const quality = useRealtimeStore((state) => state.quality);
  const lastEventAt = useRealtimeStore((state) => state.lastEventAt);
  const outboxCount = useRealtimeStore((state) => state.outbox.length);
  const viewerOffline = useViewerOffline();

  if (viewerOffline) {
    const timeLabel = lastEventAt !== null ? ` from ${formatClockHHMM(lastEventAt)}` : '';
    return (
      <div
        className="connection-banner connection-banner-offline"
        role="status"
        data-connection-state={connectionState}
        data-quality="offline"
      >
        <span className="connection-banner-mark">
          <Icon name="brokenLink" size={14} />
        </span>
        <span className="connection-banner-text">
          You&apos;re offline — showing last known info{timeLabel}
          {outboxCount > 0 ? ` · ${outboxCount} queued` : ''}
        </span>
        <FreshnessBadge state="disconnected" compact />
      </div>
    );
  }

  const isConnectingHandshake = connectionState === 'connecting' && lastEventAt === null;
  const isPoor =
    (quality === 'poor' ||
      quality === 'bad' ||
      (connectionTouched && connectionState === 'reconnecting')) &&
    !isConnectingHandshake;

  if (!isPoor) {
    return null;
  }

  return (
    <div
      className="connection-banner connection-banner-poor"
      role="status"
      data-connection-state={connectionState}
      data-quality={quality}
    >
      <span className="connection-banner-mark">
        <Icon name="clock" size={14} />
      </span>
      <span className="connection-banner-text">
        Slow connection — some info may be behind
        {outboxCount > 0 ? ` · ${outboxCount} queued` : ''}
      </span>
      <FreshnessBadge state="delayed" compact />
    </div>
  );
}
