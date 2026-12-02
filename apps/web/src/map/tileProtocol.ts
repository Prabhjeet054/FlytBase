import { addProtocol } from 'maplibre-gl';
import { MAP_TILE_CACHE } from './mapConfig';
import { httpsTileUrl } from './tileUrl';

let installed = false;

export function installTileCacheProtocol(): void {
  if (installed || typeof caches === 'undefined') return;
  installed = true;
  addProtocol('lir', async (request, abort) => {
    const data = await withTimeout(
      loadCachedTile(httpsTileUrl(request.url), request.type, abort.signal),
      8_000,
    );
    return { data };
  });
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Tile timed out')), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function cachedTile(url: string): Promise<Response | undefined> {
  const cache = await caches.open(MAP_TILE_CACHE);
  const tail = new URL(url).pathname.split('/').slice(-3).join('/');
  const requests = await cache.keys();
  const matches = requests.filter(
    (request) => request.url === url || (tail.length > 0 && request.url.includes(`/${tail}`)),
  );
  for (const request of matches) {
    const found = await cache.match(request, { ignoreVary: true });
    const usable = found ? await vectorBytes(found) : undefined;
    if (usable) return usable;
  }
  return undefined;
}

async function vectorBytes(response: Response): Promise<Response | undefined> {
  const buffer = await response.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 32) return undefined;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const decoded = await new Response(
      new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).arrayBuffer();
    return decoded.byteLength > 32 ? new Response(decoded) : undefined;
  }
  if (bytes[0] === 0x3c) return undefined;
  return new Response(buffer);
}

async function loadCachedTile(
  url: string,
  type: 'string' | 'json' | 'arrayBuffer' | 'image' | undefined,
  signal: AbortSignal,
): Promise<ArrayBuffer | string | object | ImageBitmap> {
  const hit = await cachedTile(url);
  if (hit) return decodeTile(hit, type);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(`Offline tile cache miss ${url}`);
  }
  const timeout = AbortSignal.timeout(8_000);
  const response = await fetch(url, { signal: AbortSignal.any([signal, timeout]) });
  if (!response.ok) throw new Error(`Tile ${response.status} ${url}`);
  const buffer = await response.arrayBuffer();
  const cache = await caches.open(MAP_TILE_CACHE);
  await cache.put(
    url,
    new Response(buffer.slice(0), {
      status: 200,
      headers: {
        'content-type': response.headers.get('content-type') ?? 'application/octet-stream',
      },
    }),
  );
  return decodeTile(new Response(buffer), type);
}

async function decodeTile(
  response: Response,
  type: 'string' | 'json' | 'arrayBuffer' | 'image' | undefined,
): Promise<ArrayBuffer | string | object | ImageBitmap> {
  if (type === 'json') return response.json() as Promise<object>;
  if (type === 'string') return response.text();
  if (type === 'image') return createImageBitmap(await response.blob());
  return response.arrayBuffer();
}
