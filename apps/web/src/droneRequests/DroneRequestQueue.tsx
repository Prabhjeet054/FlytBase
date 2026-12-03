import {
  DRONE_REQUEST_KIND_LABELS,
  droneRequestQueue,
  droneRequestStatusText,
  requestTargetLabel,
  requestTargetPoints,
  type DroneRequest,
  type IncidentState,
  type SocketCommandOf,
} from '@lir/shared';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../components/Icon';
import { focusMap } from '../map/mapFocus';
import { serverNow, useRealtimeStore, type RealtimeClient } from '../realtime';

const REASON_TEXT = {
  sees_target: 'already sees it',
  closest: 'closest available',
  none: 'no drone available',
} as const;

function age(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)} min`;
}

function QueueCard({
  request,
  state,
  now,
  getClient,
}: {
  request: DroneRequest;
  state: IncidentState;
  now: number;
  getClient: () => RealtimeClient | null;
}) {
  const attached = Object.values(state.drones).filter((drone) => drone.attached);
  const [droneId, setDroneId] = useState(request.suggestedDroneId ?? attached[0]?.id ?? '');
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const requester = state.participants[request.requestedBy];
  const suggested = request.suggestedDroneId ? state.drones[request.suggestedDroneId] : undefined;
  const point = requestTargetPoints(state, request.target)[0];
  const send = (payload: SocketCommandOf<'drone_request.update'>['payload']) =>
    void getClient()?.sendCommand('drone_request.update', payload);

  return (
    <article
      className={`drone-request-card ${request.urgency === 'urgent' ? 'urgent' : ''}`}
      data-drone-request={request.id}
      data-request-status={request.status}
      data-request-kind={request.kind}
      onClick={() => point && focusMap({ lat: point.lat, lng: point.lng, zoom: 18 })}
    >
      <header>
        <strong>
          {DRONE_REQUEST_KIND_LABELS[request.kind]} ·{' '}
          <span data-request-target-label>{requestTargetLabel(state, request)}</span>
        </strong>
        <small>
          {requester?.displayName ?? 'Someone'}
          {requester?.organization ? ` · ${requester.organization}` : ''} ·{' '}
          {age(now - request.timestamps.createdAt)} ago
          {request.urgency === 'urgent' ? ' · URGENT' : ''}
        </small>
      </header>
      {request.note && <p className="drone-request-note">{request.note}</p>}
      <p className="drone-request-suggestion" data-suggested-drone={request.suggestedDroneId ?? ''}>
        <Icon name="drone" size={13} />{' '}
        {suggested
          ? `Suggested: ${suggested.name} (${REASON_TEXT[request.suggestionReason ?? 'closest']})`
          : 'No drone available'}
      </p>
      {request.status !== 'open' && (
        <p className="drone-request-status">{droneRequestStatusText(state, request)}</p>
      )}
      <div className="drone-request-actions" onClick={(event) => event.stopPropagation()}>
        {request.status === 'open' && (
          <>
            <select
              aria-label="Drone to send"
              value={droneId}
              onChange={(event) => setDroneId(event.target.value)}
            >
              {attached.map((drone) => (
                <option key={drone.id} value={drone.id}>
                  {drone.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="button button-primary"
              disabled={!droneId}
              onClick={() => send({ requestId: request.id, action: 'accept', droneId })}
            >
              Accept
            </button>
          </>
        )}
        {(request.status === 'accepted' || request.status === 'in_progress') && (
          <button
            type="button"
            className="button button-primary"
            onClick={() => send({ requestId: request.id, action: 'done' })}
          >
            Done
          </button>
        )}
        {!declining ? (
          <button
            type="button"
            className="button button-secondary"
            onClick={() => setDeclining(true)}
          >
            Decline
          </button>
        ) : (
          <form
            className="drone-request-decline"
            onSubmit={(event) => {
              event.preventDefault();
              if (!reason.trim()) return;
              send({ requestId: request.id, action: 'decline', reason: reason.trim() });
            }}
          >
            <input
              aria-label="Reason for declining"
              placeholder="Why not? e.g. battery swap"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <button type="submit" className="button button-secondary" disabled={!reason.trim()}>
              Send decline
            </button>
          </form>
        )}
      </div>
    </article>
  );
}

/** The drone team's queue: urgent first, then oldest, each with its target and a suggested drone. */
export function DroneRequestQueue({ getClient }: { getClient: () => RealtimeClient | null }) {
  const state = useRealtimeStore((store) => store.incidentState);
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  const queue = useMemo(
    () => droneRequestQueue(Object.values(state.droneRequests)),
    [state.droneRequests],
  );
  return (
    <section
      className="panel-section drone-request-queue"
      data-drone-request-queue
      aria-label="Drone requests"
    >
      <div className="panel-section-heading">
        <div>
          <h2>Drone requests</h2>
          <span className="panel-subtitle">
            {queue.length === 0 ? 'Nothing waiting' : `${queue.length} open`}
          </span>
        </div>
      </div>
      {queue.map((request) => (
        <QueueCard
          key={request.id}
          request={request}
          state={state}
          now={now}
          getClient={getClient}
        />
      ))}
    </section>
  );
}
