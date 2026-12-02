import { messageIsFor } from '@lir/shared';
import { useEffect, useRef } from 'react';
import { useRealtimeStore } from '../realtime';

function shouldNotify(urgent: boolean, direct: boolean, mentioned: boolean): boolean {
  return urgent || direct || mentioned;
}

/**
 * Sends a delivered receipt for each message that reaches this device, and
 * raises a system notification for urgent, direct or @mention messages when
 * the tab is in the background.
 */
export function useMessageDelivery(selfId: string | undefined, onDelivered: (messageId: string) => void): void {
  const state = useRealtimeStore((store) => store.incidentState);
  const handled = useRef(new Set<string>());
  const callback = useRef(onDelivered);
  callback.current = onDelivered;
  const startedAt = useRef(Date.now());

  useEffect(() => {
    if (!selfId) return;
    for (const message of Object.values(state.messages)) {
      if (handled.current.has(message.id) || message.from === selfId) continue;
      if (!messageIsFor(state, message, selfId)) continue;
      handled.current.add(message.id);
      if (state.receipts[message.id]?.[selfId]?.deliveredAt === undefined) callback.current(message.id);
      const fresh = message.createdAt >= startedAt.current - 60_000;
      const direct = message.audience.type === 'direct';
      const mentioned = message.mentions?.includes(selfId) ?? false;
      if (
        fresh &&
        document.hidden &&
        shouldNotify(message.priority === 'urgent', direct, mentioned) &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      ) {
        const sender = state.participants[message.from]?.displayName ?? 'Someone';
        try {
          new Notification(`${message.priority === 'urgent' ? 'URGENT · ' : ''}${sender}`, {
            body: message.body.slice(0, 140),
            tag: message.id,
          });
        } catch {
          // Some browsers only allow notifications from a service worker.
        }
      }
    }
  }, [selfId, state]);

  useEffect(() => {
    if (selfId && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      const ask = () => void Notification.requestPermission().catch(() => undefined);
      window.addEventListener('pointerdown', ask, { once: true });
      return () => window.removeEventListener('pointerdown', ask);
    }
    return undefined;
  }, [selfId]);
}
