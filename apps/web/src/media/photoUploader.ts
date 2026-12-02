import { PHOTO_LIMITS } from '@lir/shared';
import { useSyncExternalStore } from 'react';
import { API_BASE_URL, markPhotoImportant } from '../api';

export interface PhotoContext {
  capturedAt: number;
  lat: number;
  lng: number;
  accuracyM?: number;
  headingDeg?: number;
  caption?: string;
  tags?: string[];
}

export interface PhotoJob {
  clientId: string;
  incidentId: string;
  status: 'queued' | 'uploading' | 'waiting' | 'sent' | 'failed';
  /** 0–100 across thumbnail and full image. */
  percent: number;
  thumbDone: boolean;
  mediaId?: string;
  error?: string;
  previewUrl: string;
  caption?: string;
}

type Part = 'thumb' | 'full';

interface Progress {
  uploadId: string;
  mediaId: string;
  status: string;
  chunkBytes: number;
  parts: Record<Part, { total: number; received: number; chunks: number; done: boolean }>;
}

class UploadFailed extends Error {
  constructor(
    message: string,
    readonly retry: boolean,
    readonly body?: Partial<Progress>,
  ) {
    super(message);
  }
}

const RETRY_STEPS_MS = [1_000, 2_000, 4_000, 8_000];

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Wait for the network to come back (or a short time, in case `online` never fires). */
function backOnline(ms: number) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return new Promise<void>((resolve) => {
      const done = () => {
        window.removeEventListener('online', done);
        resolve();
      };
      window.addEventListener('online', done);
    });
  }
  return delay(ms);
}

/**
 * Photo outbox: each photo goes up as a thumbnail, then the full image, in
 * 64 KB chunks at server-confirmed offsets. A dropped link waits for the
 * network and continues from the last chunk the server has.
 */
export class PhotoUploader {
  private jobs: PhotoJob[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly tokenFor: (incidentId: string) => string | null) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = () => this.jobs;

  private update(clientId: string, patch: Partial<PhotoJob>) {
    this.jobs = this.jobs.map((job) => (job.clientId === clientId ? { ...job, ...patch } : job));
    for (const listener of this.listeners) listener();
  }

  dismiss(clientId: string) {
    this.jobs = this.jobs.filter((job) => job.clientId !== clientId);
    for (const listener of this.listeners) listener();
  }

  enqueue(input: {
    incidentId: string;
    full: Blob;
    thumb: Blob;
    rawBytes: number;
    context: PhotoContext;
    important?: { groups: string[] };
  }): string {
    const clientId = crypto.randomUUID();
    this.jobs = [
      {
        clientId,
        incidentId: input.incidentId,
        status: 'queued',
        percent: 0,
        thumbDone: false,
        previewUrl: URL.createObjectURL(input.thumb),
        ...(input.context.caption ? { caption: input.context.caption } : {}),
      },
      ...this.jobs,
    ];
    for (const listener of this.listeners) listener();
    void this.run(clientId, input);
    return clientId;
  }

  private async call<T>(incidentId: string, path: string, init: RequestInit): Promise<T> {
    const token = this.tokenFor(incidentId);
    let response: Response;
    try {
      response = await fetch(`${API_BASE_URL}/api/incidents/${encodeURIComponent(incidentId)}${path}`, {
        ...init,
        credentials: 'include',
        cache: 'no-store',
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) },
      });
    } catch {
      throw new UploadFailed('Waiting for signal…', true);
    }
    const body = (await response.json().catch(() => ({}))) as T & { message?: string };
    if (!response.ok) {
      const retry = response.status >= 500 || response.status === 409 || response.status === 429;
      throw new UploadFailed(body.message ?? `Upload failed (${response.status}).`, retry, body as Partial<Progress>);
    }
    return body;
  }

  private async withRetry<T>(clientId: string, action: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await action();
        return result;
      } catch (error) {
        if (!(error instanceof UploadFailed) || !error.retry) throw error;
        this.update(clientId, { status: 'waiting' });
        await backOnline(RETRY_STEPS_MS[Math.min(attempt, RETRY_STEPS_MS.length - 1)]!);
        this.update(clientId, { status: 'uploading' });
      }
    }
  }

  private async run(
    clientId: string,
    input: Parameters<PhotoUploader['enqueue']>[0],
  ) {
    const { incidentId, full, thumb, context } = input;
    const total = full.size + thumb.size;
    try {
      this.update(clientId, { status: 'uploading' });
      let progress = await this.withRetry(clientId, () =>
        this.call<Progress>(incidentId, '/media/uploads', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            clientId,
            rawBytes: input.rawBytes,
            fullBytes: full.size,
            thumbBytes: thumb.size,
            ...context,
          }),
        }),
      );
      this.update(clientId, { mediaId: progress.mediaId });
      for (const [part, blob] of [
        ['thumb', thumb],
        ['full', full],
      ] as const) {
        let offset = progress.parts[part].received;
        while (offset < blob.size) {
          const chunk = blob.slice(offset, offset + PHOTO_LIMITS.chunkBytes);
          const at = offset;
          try {
            progress = await this.call<Progress>(
              incidentId,
              `/media/uploads/${progress.uploadId}/${part}?offset=${at}`,
              { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: chunk },
            );
          } catch (error) {
            if (!(error instanceof UploadFailed) || !error.retry) throw error;
            this.update(clientId, { status: 'waiting' });
            await backOnline(RETRY_STEPS_MS[0]!);
            this.update(clientId, { status: 'uploading' });
            // Ask where the server got to: a chunk may have landed before the link dropped.
            const uploadId = progress.uploadId;
            progress = error.body?.parts
              ? { ...progress, ...(error.body as Progress) }
              : await this.withRetry(clientId, () =>
                  this.call<Progress>(incidentId, `/media/uploads/${uploadId}`, { method: 'GET' }),
                );
          }
          offset = progress.parts[part].received;
          const sent = progress.parts.thumb.received + progress.parts.full.received;
          this.update(clientId, { percent: Math.min(99, Math.round((sent / total) * 100)) });
        }
        progress = await this.withRetry(clientId, () =>
          this.call<Progress>(incidentId, `/media/uploads/${progress.uploadId}/${part}/complete`, {
            method: 'POST',
          }),
        );
        if (part === 'thumb') {
          this.update(clientId, { thumbDone: true });
          if (input.important) {
            const token = this.tokenFor(incidentId);
            const mediaId = progress.mediaId;
            if (token) {
              void this.withRetry(clientId, () =>
                markPhotoImportant(incidentId, mediaId, input.important!.groups, token).catch((error) => {
                  throw new UploadFailed(error instanceof Error ? error.message : 'Retry', true);
                }),
              );
            }
          }
        }
      }
      this.update(clientId, { status: 'sent', percent: 100 });
    } catch (error) {
      this.update(clientId, {
        status: 'failed',
        error: error instanceof Error ? error.message : 'The photo could not be sent.',
      });
    }
  }
}

let shared: PhotoUploader | null = null;

export function photoUploader(tokenFor: (incidentId: string) => string | null): PhotoUploader {
  shared ??= new PhotoUploader(tokenFor);
  return shared;
}

export function usePhotoJobs(uploader: PhotoUploader, incidentId: string): PhotoJob[] {
  const jobs = useSyncExternalStore(uploader.subscribe, uploader.snapshot, uploader.snapshot);
  return jobs.filter((job) => job.incidentId === incidentId);
}
