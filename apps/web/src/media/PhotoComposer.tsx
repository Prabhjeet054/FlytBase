import {
  PHOTO_TAGS,
  describePhotoPlace,
  headingFromOrientation,
  nearestSiteFeature,
  zoneContainsPoint,
  type MediaRef,
} from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { getMediaUrl, getSite } from '../api';
import { serverNow, useRealtimeStore } from '../realtime';
import { compressPhoto, PhotoReadError, type CompressedPhoto } from './compressPhoto';
import type { PhotoUploader, PhotoJob } from './photoUploader';

const ZONE_CATEGORIES = new Set(['no_go', 'hazard', 'incident_area', 'search_sector']);

function useCompassHeading(): number | null {
  const [heading, setHeading] = useState<number | null>(null);
  useEffect(() => {
    const onOrientation = (event: Event) => {
      const reading = event as DeviceOrientationEvent & { webkitCompassHeading?: number };
      const value = headingFromOrientation({
        alpha: reading.alpha,
        absolute: reading.absolute || event.type === 'deviceorientationabsolute',
        ...(typeof reading.webkitCompassHeading === 'number'
          ? { webkitCompassHeading: reading.webkitCompassHeading }
          : {}),
      });
      if (value !== undefined) setHeading(Math.round(value));
    };
    window.addEventListener('deviceorientationabsolute', onOrientation);
    window.addEventListener('deviceorientation', onOrientation);
    return () => {
      window.removeEventListener('deviceorientationabsolute', onOrientation);
      window.removeEventListener('deviceorientation', onOrientation);
    };
  }, []);
  return heading;
}

/** The map's centre, read from the live map canvas when the sender moves the pin. */
function mapCentre(): { lat: number; lng: number } | null {
  const canvas = document.querySelector('.incident-map-canvas') as
    | (HTMLElement & { map?: { getCenter?: () => { lat: number; lng: number } } })
    | null;
  const centre = canvas?.map?.getCenter?.();
  return centre ? { lat: centre.lat, lng: centre.lng } : null;
}

export function PhotoComposer({
  incidentId,
  siteId,
  sessionToken,
  selfParticipantId,
  teams,
  uploader,
  onClose,
}: {
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  selfParticipantId?: string;
  teams: readonly string[];
  uploader: PhotoUploader;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [photo, setPhoto] = useState<(CompressedPhoto & { rawBytes: number; preview: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [important, setImportant] = useState(false);
  const [groups, setGroups] = useState<string[]>([]);
  const [pin, setPin] = useState<{ lat: number; lng: number } | null>(null);
  const heading = useCompassHeading();
  const me = useRealtimeStore((state) =>
    selfParticipantId ? state.incidentState.participants[selfParticipantId] : undefined,
  );
  const annotations = useRealtimeStore((state) => state.incidentState.annotations);
  const siteQuery = useQuery({
    queryKey: ['site', siteId, incidentId],
    queryFn: () => getSite(siteId ?? '', incidentId, sessionToken),
    enabled: Boolean(siteId),
    staleTime: 300_000,
    retry: false,
  });

  const position = pin ?? (me?.position ? { lat: me.position.lat, lng: me.position.lng } : null);
  const accuracyM = pin ? undefined : me?.position?.accuracyM;
  const nearest = position && siteQuery.data ? nearestSiteFeature(siteQuery.data.features, position) : null;
  const zones = position
    ? Object.values(annotations).filter(
        (annotation) =>
          annotation.status === 'active' &&
          ZONE_CATEGORIES.has(annotation.category) &&
          zoneContainsPoint(annotation, position),
      )
    : [];

  useEffect(() => () => {
    if (photo) URL.revokeObjectURL(photo.preview);
  }, [photo]);

  async function choose(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const compressed = await compressPhoto(file);
      setPhoto({ ...compressed, rawBytes: file.size, preview: URL.createObjectURL(compressed.thumb) });
    } catch (caught) {
      setPhoto(null);
      setError(caught instanceof PhotoReadError ? caught.message : 'This photo could not be prepared.');
    } finally {
      setBusy(false);
    }
  }

  function send() {
    if (!photo || !position) return;
    const text = [caption.trim(), ...tags.filter((tag) => !caption.includes(tag))].filter(Boolean).join(' · ');
    uploader.enqueue({
      incidentId,
      full: photo.full,
      thumb: photo.thumb,
      rawBytes: photo.rawBytes,
      context: {
        capturedAt: Math.round(serverNow()),
        lat: position.lat,
        lng: position.lng,
        ...(accuracyM !== undefined ? { accuracyM } : {}),
        ...(heading !== null ? { headingDeg: heading } : {}),
        ...(text ? { caption: text.slice(0, 500) } : {}),
        ...(tags.length ? { tags } : {}),
      },
      ...(important ? { important: { groups } } : {}),
    });
    onClose();
  }

  return (
    <section className="photo-composer" role="dialog" aria-label="Share a photo">
      <header className="annotation-composer-head">
        <h3>Share a photo</h3>
        <button type="button" className="text-button" onClick={onClose}>
          Cancel
        </button>
      </header>
      <input
        ref={inputRef}
        className="visually-hidden"
        type="file"
        accept="image/*"
        capture="environment"
        aria-label="Photo file"
        data-photo-input
        onChange={(event) => void choose(event.target.files?.[0])}
      />
      {!photo && (
        <button
          type="button"
          className="button button-primary photo-take"
          disabled={busy}
          onClick={() => inputRef.current?.click()}
        >
          {busy ? 'Preparing photo…' : 'Take a photo'}
        </button>
      )}
      {error && (
        <p className="form-error" role="alert" data-photo-error>
          {error}
        </p>
      )}
      {photo && (
        <>
          <img className="photo-preview" src={photo.preview} alt="Photo to send" />
          <label className="annotation-field">
            <span>Caption</span>
            <textarea
              id="photo-caption"
              rows={2}
              maxLength={400}
              value={caption}
              onChange={(event) => setCaption(event.target.value)}
              placeholder="What does it show?"
            />
          </label>
          <div className="photo-tags" role="group" aria-label="Quick tags">
            {PHOTO_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                className="filter-chip"
                aria-pressed={tags.includes(tag)}
                onClick={() =>
                  setTags((current) => (current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]))
                }
              >
                {tag}
              </button>
            ))}
          </div>
          <dl className="photo-context" data-photo-context>
            <dt>Where</dt>
            <dd data-photo-place>
              {position
                ? `${describePhotoPlace(nearest)}${accuracyM !== undefined ? ` · ±${Math.round(accuracyM)} m` : ''}`
                : 'Waiting for your position…'}
            </dd>
            <dt>Facing</dt>
            <dd data-photo-heading>{heading !== null ? `${heading}°` : 'Unknown'}</dd>
            {zones.length > 0 && (
              <>
                <dt>Zone</dt>
                <dd>{zones.map((zone) => zone.callsign ?? zone.label).join(', ')}</dd>
              </>
            )}
          </dl>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              const centre = mapCentre();
              if (centre) setPin(centre);
            }}
          >
            {pin ? 'Pin moved to the map centre' : 'Move the pin to the map centre'}
          </button>
          <label className="photo-important">
            <input
              type="checkbox"
              checked={important}
              onChange={(event) => setImportant(event.target.checked)}
              data-photo-important
            />
            Mark as important (alerts command{teams.length ? ' and chosen teams' : ''})
          </label>
          {important && teams.length > 0 && (
            <div className="photo-tags" role="group" aria-label="Also alert">
              {teams.map((team) => (
                <button
                  key={team}
                  type="button"
                  className="filter-chip"
                  aria-pressed={groups.includes(team)}
                  onClick={() =>
                    setGroups((current) =>
                      current.includes(team) ? current.filter((item) => item !== team) : [...current, team],
                    )
                  }
                >
                  {team}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="button button-primary" disabled={!position} onClick={send}>
            Send photo
          </button>
        </>
      )}
    </section>
  );
}

/** The sender's own uploads: "Uploading 40%…", then sent. */
export function PhotoUploadsTray({
  jobs,
  onDismiss,
}: {
  jobs: readonly PhotoJob[];
  onDismiss: (clientId: string) => void;
}) {
  if (jobs.length === 0) return null;
  return (
    <div className="photo-tray" aria-live="polite">
      {jobs.map((job) => (
        <article className="photo-job" key={job.clientId} data-photo-job={job.status}>
          <img src={job.previewUrl} alt="" />
          <div>
            <strong>{job.caption ?? 'Photo'}</strong>
            <small data-photo-progress>
              {job.status === 'sent'
                ? 'Sent'
                : job.status === 'failed'
                  ? (job.error ?? 'Not sent')
                  : job.status === 'waiting'
                    ? `Waiting for signal — ${job.percent}% sent`
                    : `Uploading ${job.percent}%…`}
            </small>
          </div>
          {(job.status === 'sent' || job.status === 'failed') && (
            <button type="button" className="text-button" onClick={() => onDismiss(job.clientId)}>
              Dismiss
            </button>
          )}
        </article>
      ))}
    </div>
  );
}

/** A photo in the feed: thumbnail at once, full image when it has arrived. */
export function PhotoFeedRow({
  incidentId,
  media,
  senderName,
  sessionToken,
}: {
  incidentId: string;
  media: MediaRef & { sharedBy: string };
  senderName: string;
  sessionToken: string | null;
}) {
  const ready = media.status !== 'uploading';
  const thumb = useQuery({
    queryKey: ['media-url', media.id, 'thumbnail'],
    queryFn: () => getMediaUrl(incidentId, media.id, 'thumbnail', sessionToken!),
    enabled: Boolean(sessionToken),
    staleTime: 60_000,
  });
  const full = useQuery({
    queryKey: ['media-url', media.id, 'original', media.status ?? 'ready'],
    queryFn: () => getMediaUrl(incidentId, media.id, 'original', sessionToken!),
    enabled: Boolean(sessionToken) && ready,
    staleTime: 60_000,
  });
  return (
    <article
      className={`feed-row photo-feed-row ${media.important ? 'photo-important-row' : ''}`}
      data-feed-photo={media.id}
      data-photo-status={media.status ?? 'ready'}
    >
      <time>
        {new Date(media.capturedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
      </time>
      {thumb.data ? (
        <a
          href={full.data?.url ?? thumb.data.url}
          target="_blank"
          rel="noreferrer"
          className="photo-thumb-link"
          data-full-ready={full.data ? 'true' : 'false'}
        >
          <img className="photo-thumb" src={thumb.data.url} alt={media.caption ?? 'Field photo'} data-media-thumb />
        </a>
      ) : (
        <span className="photo-thumb photo-thumb-empty" />
      )}
      <div>
        <strong>
          {media.important ? 'Important: ' : ''}
          {media.caption ?? 'Photo'}
        </strong>
        <small>
          {senderName}
          {media.nearestFeature ? ` · near ${media.nearestFeature}` : ''}
          {media.headingDeg !== undefined ? ` · facing ${Math.round(media.headingDeg)}°` : ''}
          {ready ? '' : ' · full image on its way'}
        </small>
      </div>
    </article>
  );
}
