import type { QueryClient } from '@tanstack/react-query';

export interface ClosedIncident {
  endedAt: number | null;
  closedBy: string;
}

function closedIncidentKey(incidentId: string) {
  return `closed-incident:${incidentId}`;
}

export function readClosedIncident(incidentId: string): ClosedIncident | null {
  const stored = window.localStorage.getItem(closedIncidentKey(incidentId));
  if (!stored) return null;
  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch (error) {
    console.error('Stored incident closure state is invalid.', error);
    return null;
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    !('endedAt' in value) ||
    !('closedBy' in value) ||
    (typeof value.endedAt !== 'number' && value.endedAt !== null) ||
    typeof value.closedBy !== 'string'
  ) {
    console.error('Stored incident closure state has an invalid shape.');
    return null;
  }
  return { endedAt: value.endedAt, closedBy: value.closedBy };
}

export function storeClosedIncident(incidentId: string, closedIncident: ClosedIncident) {
  window.localStorage.setItem(closedIncidentKey(incidentId), JSON.stringify(closedIncident));
}

export async function clearIncidentClientData(
  incidentId: string,
  sessionToken: string | null,
  queryClient: QueryClient,
) {
  const belongsToIncident = (query: { queryKey: readonly unknown[] }) =>
    query.queryKey.includes(incidentId);
  await queryClient.cancelQueries({ predicate: belongsToIncident });
  queryClient.removeQueries({ predicate: belongsToIncident });

  for (const storage of [window.localStorage, window.sessionStorage]) {
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key && key !== closedIncidentKey(incidentId) && key.includes(incidentId)) {
        storage.removeItem(key);
      }
    }
  }
  if (sessionToken && window.localStorage.getItem('last-incident-session-token') === sessionToken) {
    window.localStorage.removeItem('last-incident-session-token');
  }

  const cleanup = await Promise.allSettled([
    clearIndexedDbIncident(incidentId),
    clearServiceWorkerIncidentCache(incidentId),
  ]);
  const failures = cleanup.filter((result) => result.status === 'rejected');
  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((result) => (result.status === 'rejected' ? result.reason : undefined)),
      'Could not completely clear cached incident data.',
    );
  }
}

async function clearIndexedDbIncident(incidentId: string) {
  if (!('indexedDB' in window) || typeof window.indexedDB.databases !== 'function') return;
  const databases = await window.indexedDB.databases();
  for (const info of databases) {
    if (!info.name) continue;
    if (info.name.includes(incidentId)) {
      await deleteDatabase(info.name);
      continue;
    }
    const database = await openDatabase(info.name);
    if (database.objectStoreNames.length === 0) {
      database.close();
      continue;
    }
    await clearDatabaseRecords(database, incidentId);
  }
}

function deleteDatabase(name: string) {
  return new Promise<void>((resolve, reject) => {
    const request = window.indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error(`Could not delete IndexedDB ${name}.`));
    request.onblocked = () => reject(new Error(`Deleting IndexedDB ${name} was blocked.`));
  });
}

function openDatabase(name: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(`Could not open IndexedDB ${name}.`));
    request.onblocked = () => reject(new Error(`Opening IndexedDB ${name} was blocked.`));
  });
}

function clearDatabaseRecords(database: IDBDatabase, incidentId: string) {
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(Array.from(database.objectStoreNames), 'readwrite');
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () => {
      database.close();
      reject(transaction.error ?? new Error(`Could not clear IndexedDB ${database.name}.`));
    };
    transaction.onabort = () => {
      database.close();
      reject(transaction.error ?? new Error(`Could not clear IndexedDB ${database.name}.`));
    };
    for (const storeName of Array.from(database.objectStoreNames)) {
      const cursorRequest = transaction.objectStore(storeName).openCursor();
      cursorRequest.onerror = () => transaction.abort();
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        const value: unknown = cursor.value;
        const hasIncidentId =
          typeof value === 'object' &&
          value !== null &&
          'incidentId' in value &&
          value.incidentId === incidentId;
        if (hasIncidentId || String(cursor.key).includes(incidentId)) cursor.delete();
        cursor.continue();
      };
    }
  });
}

function clearServiceWorkerIncidentCache(incidentId: string) {
  if (!('serviceWorker' in navigator)) return Promise.resolve();
  return navigator.serviceWorker.getRegistration().then((registration) => {
    const worker = navigator.serviceWorker.controller ?? registration?.active;
    if (!worker) return;
    return new Promise<void>((resolve, reject) => {
      const channel = new MessageChannel();
      const timeout = window.setTimeout(() => {
        channel.port1.close();
        reject(new Error('Timed out clearing the incident service worker cache.'));
      }, 3_000);
      channel.port1.onmessage = (event: MessageEvent<{ ok: boolean; error?: string }>) => {
        window.clearTimeout(timeout);
        channel.port1.close();
        if (event.data.ok) resolve();
        else
          reject(
            new Error(event.data.error ?? 'Could not clear the incident service worker cache.'),
          );
      };
      worker.postMessage({ type: 'CLEAR_INCIDENT', incidentId }, [channel.port2]);
    });
  });
}
