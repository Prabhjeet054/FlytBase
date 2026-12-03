import { FEED_EVENT_TYPES, type IncidentEvent } from '@lir/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../api';
import type { RealtimeClient } from '../realtime';
import { useRealtimeStore } from '../realtime';

const FEED_TYPES = new Set<string>(FEED_EVENT_TYPES);
export const FEED_PAGE_SIZE = 100;

export async function getFeedPage(
  incidentId: string,
  sessionToken: string,
  before?: number,
): Promise<{ events: IncidentEvent[]; nextBefore: number | null }> {
  const params = new URLSearchParams({ feed: '1', limit: String(FEED_PAGE_SIZE) });
  if (before !== undefined) params.set('before', String(before));
  const response = await fetch(
    `${API_BASE_URL}/api/incidents/${encodeURIComponent(incidentId)}/events?${params}`,
    {
      headers: { authorization: `Bearer ${sessionToken}` },
      credentials: 'include',
      cache: 'no-store',
    },
  );
  if (!response.ok) throw new Error(`Feed request failed (${response.status}).`);
  return (await response.json()) as { events: IncidentEvent[]; nextBefore: number | null };
}

/**
 * Feed events: the newest page from the server, older pages on demand, and
 * live events from the socket. After a reconnect the newest page is fetched
 * again, so anything replayed in a batch is not missed.
 */
export function useFeedEvents(input: {
  incidentId: string;
  sessionToken: string | null;
  getClient: () => RealtimeClient | null;
}) {
  const { incidentId, sessionToken, getClient } = input;
  const store = useRef(new Map<number, IncidentEvent>());
  const [version, setVersion] = useState(0);
  const [nextBefore, setNextBefore] = useState<number | null | undefined>(undefined);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const connectionState = useRealtimeStore((state) => state.connectionState);

  const merge = useCallback((events: readonly IncidentEvent[]) => {
    let changed = false;
    for (const event of events) {
      if (!store.current.has(event.seq)) {
        store.current.set(event.seq, event);
        changed = true;
      }
    }
    if (changed) setVersion((value) => value + 1);
  }, []);

  const loadNewest = useCallback(async () => {
    if (!sessionToken) return;
    try {
      const page = await getFeedPage(incidentId, sessionToken);
      merge(page.events);
      setNextBefore((current) => (current === undefined ? page.nextBefore : current));
    } catch {
      // Offline: the live stream and the next reconnect fill it in.
    }
  }, [incidentId, merge, sessionToken]);

  const loadOlder = useCallback(async () => {
    if (!sessionToken || nextBefore == null || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await getFeedPage(incidentId, sessionToken, nextBefore);
      merge(page.events);
      // Stop rather than loop if a page does not move the cursor back.
      setNextBefore(
        page.nextBefore !== null && page.nextBefore < nextBefore ? page.nextBefore : null,
      );
    } catch {
      // Try again when the sentinel is next in view.
    } finally {
      setLoadingOlder(false);
    }
  }, [incidentId, loadingOlder, merge, nextBefore, sessionToken]);

  useEffect(() => {
    if (connectionState === 'connected') void loadNewest();
  }, [connectionState, loadNewest]);

  useEffect(() => {
    const client = getClient();
    if (!client) return;
    return client.onEvent((event) => {
      if (FEED_TYPES.has(event.type)) merge([event]);
    });
  }, [getClient, merge, connectionState]);

  const events = useRef<IncidentEvent[]>([]);
  const builtFor = useRef(-1);
  if (builtFor.current !== version) {
    events.current = [...store.current.values()].sort((left, right) => left.seq - right.seq);
    builtFor.current = version;
  }

  return {
    events: events.current,
    version,
    hasOlder: nextBefore !== null && nextBefore !== undefined,
    loaded: nextBefore !== undefined,
    loadingOlder,
    loadOlder,
  };
}
