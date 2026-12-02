import { useQuery } from '@tanstack/react-query';
import { getIncidentRealtimeStats } from '../api';

export function RealtimeDebugPanel({
  incidentId,
  sessionToken,
}: {
  incidentId: string;
  sessionToken: string | null;
}) {
  const statsQuery = useQuery({
    queryKey: ['incident-realtime-stats', incidentId],
    queryFn: () => getIncidentRealtimeStats(incidentId, sessionToken!),
    enabled: Boolean(incidentId && sessionToken),
    refetchInterval: 2_000,
    retry: false,
  });

  const sockets = statsQuery.data?.sockets ?? [];

  return (
    <section
      className="panel-section realtime-debug-panel"
      aria-label="Realtime send scheduler stats"
    >
      <div className="panel-section-heading">
        <div>
          <h2>Network scheduler stats</h2>
          <span className="panel-subtitle">{sockets.length} active socket(s)</span>
        </div>
      </div>
      {sockets.length === 0 ? (
        <p className="panel-empty-state">No active sockets connected.</p>
      ) : (
        <div className="debug-socket-list">
          {sockets.map((socket) => (
            <div
              className="debug-socket-row"
              key={socket.socketId}
              data-socket-id={socket.socketId}
            >
              <strong>
                {socket.role} · {socket.quality} ({socket.videoMode})
              </strong>
              <small>
                Budget {socket.tickBudgetBytes}B/50ms · Buffer {socket.writeBufferLength} · Video{' '}
                {socket.recentVideoFps.toFixed(2)} fps ({socket.videoFramesSent} sent /{' '}
                {socket.droppedFrames} dropped) · Coalesced {socket.coalescedItems}
              </small>
              <small>
                Queued P0:{socket.queuedBytesByPriority.P0}B P1:{socket.queuedBytesByPriority.P1}B
                P2:
                {socket.queuedBytesByPriority.P2}B P3:{socket.queuedBytesByPriority.P3}B P4:
                {socket.queuedBytesByPriority.P4}B P5:{socket.queuedBytesByPriority.P5}B
              </small>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
