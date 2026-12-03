import {
  DRONE_REQUEST_KIND_LABELS,
  droneRequestInvolves,
  droneRequestStatusText,
  requestTargetLabel,
  type DroneRequest,
  type IncidentState,
} from '@lir/shared';
import { useEffect, useMemo, useRef } from 'react';
import { Icon } from '../components/Icon';
import { serverNow, useRealtimeStore } from '../realtime';
import { useUiStore } from '../stores/ui';
import { openDroneView } from './askDrone';

/** Finished requests stay visible this long. */
const KEEP_FINISHED_MS = 10 * 60_000;

function signature(request: DroneRequest): string {
  return `${request.status}:${request.coverage ?? ''}`;
}

/**
 * Requests that concern me, with their live status (Sent → Accepted by … →
 * In progress → Done), an "Open Drone 2 view" button, and the "Drone 1 is
 * watching Crew 2" chip for a follow. Each change is also announced.
 */
export function MyDroneRequests({ viewerParticipantId }: { viewerParticipantId?: string }) {
  const state = useRealtimeStore((store) => store.incidentState) as IncidentState;
  const addToast = useUiStore((store) => store.addToast);
  const seen = useRef(new Map<string, string>());
  const opened = useRef(new Set<string>());

  const mine = useMemo(() => {
    if (!viewerParticipantId) return [];
    const now = serverNow();
    return Object.values(state.droneRequests)
      .filter((request) => droneRequestInvolves(state, request, viewerParticipantId))
      .filter(
        (request) =>
          request.status === 'open' ||
          request.status === 'accepted' ||
          request.status === 'in_progress' ||
          now - (request.timestamps.updatedAt ?? request.timestamps.createdAt) < KEEP_FINISHED_MS,
      )
      .sort((left, right) => right.timestamps.createdAt - left.timestamps.createdAt);
  }, [state, viewerParticipantId]);

  useEffect(() => {
    for (const request of mine) {
      const now = signature(request);
      const before = seen.current.get(request.id);
      seen.current.set(request.id, now);
      // "Show me this again": the system picked the drone, so open its view at once.
      if (
        request.kind === 'revisit_detection' &&
        request.requestedBy === viewerParticipantId &&
        request.suggestedDroneId &&
        !opened.current.has(request.id)
      ) {
        opened.current.add(request.id);
        openDroneView(request.suggestedDroneId);
      }
      if (before === undefined || before === now) continue;
      const text = droneRequestStatusText(state, request);
      addToast(
        request.coverage === 'lost' ? `${text}: out of view for 20 s.` : `Drone request: ${text}`,
        request.coverage === 'lost' || request.status === 'declined' ? 'warning' : 'info',
      );
    }
  }, [addToast, mine, state, viewerParticipantId]);

  if (mine.length === 0) return null;
  return (
    <div className="my-drone-requests" data-my-drone-requests>
      {mine.map((request) => {
        const droneId =
          request.assignedDroneId ??
          (request.kind === 'revisit_detection' ? request.suggestedDroneId : undefined);
        const drone = droneId ? state.drones[droneId] : undefined;
        const watching = request.kind === 'follow' && request.status === 'in_progress';
        return (
          <article
            key={request.id}
            className={`feed-row my-drone-request ${request.coverage === 'lost' ? 'lost' : ''}`}
            data-my-drone-request={request.id}
            data-request-status={request.status}
          >
            <span className="feed-icon">
              <Icon name="drone" size={15} />
            </span>
            <div>
              <strong>
                {DRONE_REQUEST_KIND_LABELS[request.kind]} · {requestTargetLabel(state, request)}
              </strong>
              <small data-request-status-text>{droneRequestStatusText(state, request)}</small>
              {watching && (
                <span
                  className={`message-chip follow-chip ${request.coverage === 'lost' ? 'lost' : ''}`}
                  data-follow-chip
                  data-coverage={request.coverage ?? 'covered'}
                >
                  {droneRequestStatusText(state, request)}
                </span>
              )}
            </div>
            {drone && request.status !== 'declined' && (
              <button
                type="button"
                className="button button-secondary"
                onClick={() => openDroneView(drone.id)}
              >
                Open {drone.name} view
              </button>
            )}
          </article>
        );
      })}
    </div>
  );
}
