/* global self, caches, URL */

self.addEventListener('message', (event) => {
  const message = event.data;
  if (message?.type !== 'CLEAR_INCIDENT' || typeof message.incidentId !== 'string') return;

  const port = event.ports?.[0];
  event.waitUntil(
    (async () => {
      for (const cacheName of await caches.keys()) {
        if (cacheName.includes(message.incidentId)) {
          await caches.delete(cacheName);
          continue;
        }
        const cache = await caches.open(cacheName);
        for (const request of await cache.keys()) {
          const url = new URL(request.url);
          if (
            url.pathname.includes(`/api/incidents/${message.incidentId}`) ||
            url.searchParams.get('incidentId') === message.incidentId
          ) {
            await cache.delete(request);
          }
        }
      }
      port?.postMessage({ ok: true });
    })().catch((error) => {
      port?.postMessage({ ok: false, error: String(error) });
    }),
  );
});
