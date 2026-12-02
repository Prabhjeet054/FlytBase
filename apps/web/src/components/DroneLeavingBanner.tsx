import { serverNow, useRealtimeStore } from '../realtime';
import { leavingNotices } from './leavingNotice';

export function DroneLeavingBanner({
  viewerParticipantId,
  viewedDroneId,
}: {
  viewerParticipantId?: string;
  viewedDroneId?: string | null;
}) {
  const state = useRealtimeStore((store) => store.incidentState);
  const viewer = viewerParticipantId
    ? state.participants[viewerParticipantId]?.position
    : undefined;
  const notices = leavingNotices({
    state,
    viewer: viewer ? { lat: viewer.lat, lng: viewer.lng } : null,
    viewedDroneId,
    now: serverNow(),
  });
  if (notices.length === 0) return null;
  return (
    <div className="drone-leaving-stack">
      {notices.map((notice) => (
        <p
          key={notice.droneId}
          className={`drone-leaving-banner drone-leaving-${notice.kind}`}
          role="status"
        >
          {notice.text}
          {notice.suggestion ? `. ${notice.suggestion}` : ''}
        </p>
      ))}
    </div>
  );
}
