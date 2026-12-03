import { isUrgentOrder, urgentDelivery, type DeliveryState } from '@lir/shared';
import { useEffect, useState } from 'react';
import { serverNow, useRealtimeStore } from '../realtime';

const STATE_LABELS: Record<DeliveryState, string> = {
  not_delivered: 'Not delivered',
  delivered: 'Delivered',
  seen: 'Seen',
  acknowledged: 'Acknowledged',
};

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Proof of delivery for the sender's latest urgent order: every recipient's
 * state, live, with Call and Resend for anyone who has not acknowledged in 30 s.
 */
export function UrgentDeliveryPanel({
  selfParticipantId,
  onResend,
}: {
  selfParticipantId?: string;
  onResend: (messageId: string, participantIds?: string[]) => void;
}) {
  const state = useRealtimeStore((store) => store.incidentState);
  const now = useNow(1_000);
  const [closed, setClosed] = useState<string | null>(null);
  const message = Object.values(state.messages)
    .filter((item) => item.from === selfParticipantId && isUrgentOrder(item))
    .sort((left, right) => right.createdAt - left.createdAt)[0];
  if (!message || closed === message.id) return null;
  const rows = urgentDelivery(state, message, now, clock);
  const acked = rows.filter((row) => row.state === 'acknowledged').length;
  const overdue = rows.filter((row) => row.overdue);
  return (
    <section className="urgent-delivery" aria-label="Urgent order delivery" data-urgent-delivery={message.id}>
      <header>
        <div>
          <p className="eyebrow">Urgent order · {clock(message.createdAt)}</p>
          <strong>{message.body}</strong>
        </div>
        <h3 data-ack-count={`${acked}/${rows.length}`}>
          Acknowledged {acked}/{rows.length}
        </h3>
        <button type="button" className="text-button" onClick={() => setClosed(message.id)}>
          Hide
        </button>
      </header>
      {overdue.length > 0 && (
        <div className="urgent-delivery-overdue">
          <span>{overdue.length} not confirmed after 30 s</span>
          <button type="button" className="button button-secondary" onClick={() => onResend(message.id)}>
            Resend to all of them
          </button>
        </div>
      )}
      <ul>
        {rows.map((row) => (
          <li
            key={row.participantId}
            data-recipient={row.name}
            data-delivery-state={row.state}
            data-overdue={row.overdue ? 'true' : 'false'}
            data-escalated={row.escalated ? 'true' : 'false'}
            className={row.overdue ? 'overdue' : ''}
          >
            <span className="urgent-delivery-name">{row.name}</span>
            <span className="urgent-delivery-state">
              {STATE_LABELS[row.state]}
              {row.at !== undefined ? ` ${clock(row.at)}` : ''}
              {row.reason ? ` — ${row.reason}` : ''}
              {row.escalated ? ' · escalated' : ''}
            </span>
            {row.overdue && (
              <span className="urgent-delivery-actions">
                {row.phone && (
                  <a className="button button-secondary" href={`tel:${row.phone.replace(/[^+0-9]/g, '')}`}>
                    Call
                  </a>
                )}
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => onResend(message.id, [row.participantId])}
                >
                  Resend
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
