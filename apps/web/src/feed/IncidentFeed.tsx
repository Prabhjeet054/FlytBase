import {
  FEED_FILTERS,
  FEED_FILTER_LABELS,
  buildFeed,
  describePhotoPlace,
  filterFeed,
  nearestSiteFeature,
  type FeedFilter,
  type FeedItem,
  type FeedKind,
  type IncidentState,
  type MediaRef,
} from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { getMediaUrl, getSite, type SiteFeature } from '../api';
import { Icon, type IconName } from '../components/Icon';
import { focusMap } from '../map/mapFocus';
import { PhotoFeedRow } from '../media/PhotoComposer';
import { serverNow, useRealtimeStore, type RealtimeClient } from '../realtime';
import { askDrone } from '../droneRequests/askDrone';
import { MiniMap } from './MiniMap';
import { useFeedEvents } from './useFeedEvents';

const ICONS: Record<FeedKind, IconName> = {
  message: 'message',
  order: 'alert',
  photo: 'camera',
  voice: 'mic',
  snapshot: 'camera',
  live: 'radio',
  annotation: 'mapPin',
  zone: 'shield',
  drone: 'drone',
  detection: 'target',
  alert: 'alert',
  person: 'people',
  command: 'people',
  request: 'drone',
  incident: 'activity',
};

/** True while a media query matches (used to skip feeds hidden by the layout). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

/** Keep the previous object for an item that did not change, so memoised rows skip re-rendering. */
function sameItem(left: FeedItem, right: FeedItem): boolean {
  return (
    left.seq === right.seq &&
    left.title === right.title &&
    left.detail === right.detail &&
    left.actorName === right.actorName &&
    left.important === right.important &&
    left.kind === right.kind &&
    left.annotationId === right.annotationId &&
    left.mediaId === right.mediaId
  );
}

/** Height of a collapsed phone row (CSS `.feed-item.compact:not(.expanded)`). */
const COMPACT_ROW_PX = 56;

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function agoWords(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h ${minutes % 60} min ago`;
}

function useNow(ms: number): number {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

/** The drone's archived still closest to a moment (keyframes are 5 s apart). */
function keyframeAt(media: IncidentState['media'], droneId: string, at: number): MediaRef | null {
  let best: MediaRef | null = null;
  let bestGap = 30_000;
  for (const item of Object.values(media)) {
    if (item.kind !== 'snapshot' || item.sharedBy !== droneId) continue;
    const gap = Math.abs(item.capturedAt - at);
    if (gap <= bestGap) {
      best = item;
      bestGap = gap;
    }
  }
  return best;
}

function Keyframe({
  incidentId,
  media,
  sessionToken,
}: {
  incidentId: string;
  media: MediaRef;
  sessionToken: string | null;
}) {
  const url = useQuery({
    queryKey: ['media-url', media.id, 'original'],
    queryFn: () => getMediaUrl(incidentId, media.id, 'original', sessionToken ?? ''),
    enabled: Boolean(sessionToken),
    staleTime: 60_000,
  });
  return (
    <figure
      className="feed-keyframe"
      data-feed-keyframe={media.id}
      data-captured-at={media.capturedAt}
    >
      {url.data ? (
        <img src={url.data.url} alt={`Drone view at ${clock(media.capturedAt)}`} />
      ) : (
        <span>Loading drone view…</span>
      )}
      <figcaption>Drone view at {clock(media.capturedAt)}</figcaption>
    </figure>
  );
}

const FeedRow = memo(function FeedRow({
  entry,
  now,
  place,
  compact,
  expanded,
  onToggle,
  state,
  incidentId,
  sessionToken,
}: {
  entry: FeedItem;
  now: number;
  place: string | null;
  compact: boolean;
  expanded: boolean;
  onToggle: (id: string) => void;
  state: Pick<IncidentState, 'annotations' | 'drones' | 'media' | 'participants'>;
  incidentId: string;
  sessionToken: string | null;
}) {
  const annotation = entry.annotationId ? state.annotations[entry.annotationId] : undefined;
  const drone = entry.droneId ? state.drones[entry.droneId] : undefined;
  const photo = entry.kind === 'photo' && entry.mediaId ? state.media[entry.mediaId] : undefined;
  const keyframe =
    expanded && entry.droneId ? keyframeAt(state.media, entry.droneId, entry.at) : null;
  const showDetail = !compact || expanded;
  return (
    <article
      className={`feed-row feed-item ${entry.important ? 'important' : ''} ${compact ? 'compact' : ''} ${expanded ? 'expanded' : ''}`}
      data-feed-item={entry.kind}
      data-feed-seq={entry.seq}
      data-feed-important={entry.important ? 'true' : 'false'}
      {...(entry.kind === 'snapshot' ? { 'data-feed-snapshot': 'true' } : {})}
      onClick={() => {
        if (entry.lat !== undefined && entry.lng !== undefined) {
          focusMap({
            lat: entry.lat,
            lng: entry.lng,
            zoom: 17,
            ...(entry.annotationId ? { annotationId: entry.annotationId } : {}),
          });
        }
        onToggle(entry.id);
      }}
    >
      <time dateTime={new Date(entry.at).toISOString()} title={agoWords(now - entry.at)}>
        {clock(entry.at)}
      </time>
      <span className="feed-icon">
        <Icon name={ICONS[entry.kind]} size={15} />
      </span>
      <div className="feed-item-body">
        <strong className="feed-item-title">{entry.title}</strong>
        <small className="feed-item-meta">
          {entry.actorName}
          {entry.actorOrg ? ` · ${entry.actorOrg}` : ''} ·{' '}
          <span data-feed-ago>{agoWords(now - entry.at)}</span>
          {entry.detail && showDetail ? ` · ${entry.detail}` : ''}
        </small>
        {showDetail && (
          <span className="feed-chips">
            {place && (
              <span className="message-chip" data-chip="place">
                <Icon name="mapPin" size={12} /> {place}
              </span>
            )}
            {annotation?.callsign && (
              <span className="message-chip" data-chip="annotation">
                {annotation.callsign} · {annotation.label}
              </span>
            )}
            {drone && (
              <span className="message-chip" data-chip="drone">
                <Icon name="drone" size={12} /> {drone.name}
              </span>
            )}
          </span>
        )}
        {annotation?.geometry && showDetail && <MiniMap annotation={annotation} />}
        {showDetail &&
          (entry.kind === 'detection' || entry.kind === 'snapshot') &&
          entry.lat !== undefined &&
          entry.lng !== undefined && (
            <button
              type="button"
              className="button button-secondary feed-revisit"
              onClick={(event) => {
                event.stopPropagation();
                askDrone({
                  kind: 'revisit_detection',
                  target: { lat: entry.lat!, lng: entry.lng! },
                  targetLabel: entry.title,
                  note: 'Show me this again',
                  ...(entry.mediaId ? { sourceMediaId: entry.mediaId } : {}),
                });
              }}
            >
              <Icon name="drone" size={13} /> Show me this again
            </button>
          )}
        {photo && showDetail && (
          <PhotoFeedRow
            incidentId={incidentId}
            media={photo}
            senderName={state.participants[photo.sharedBy]?.displayName ?? 'Someone'}
            sessionToken={sessionToken}
          />
        )}
        {keyframe && (
          <Keyframe incidentId={incidentId} media={keyframe} sessionToken={sessionToken} />
        )}
      </div>
    </article>
  );
});

/**
 * Everything that happened, newest first, as this viewer may see it: derived
 * from events with the shared `feedItemFor`, the same function review uses.
 */
export function IncidentFeed({
  incidentId,
  siteId,
  sessionToken,
  viewerParticipantId,
  getClient,
  compact = false,
  pinned,
}: {
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  viewerParticipantId?: string;
  getClient: () => RealtimeClient | null;
  compact?: boolean;
  /** Cards kept above the items (live views, a pending handover). */
  pinned?: ReactNode;
}) {
  const feed = useFeedEvents({ incidentId, sessionToken, getClient });
  const participants = useRealtimeStore((store) => store.incidentState.participants);
  const drones = useRealtimeStore((store) => store.incidentState.drones);
  const annotations = useRealtimeStore((store) => store.incidentState.annotations);
  const media = useRealtimeStore((store) => store.incidentState.media);
  const liveShares = useRealtimeStore((store) => store.incidentState.liveShares);
  const now = useNow(30_000);
  const [filter, setFilter] = useState<FeedFilter>('all');
  const [importantOnly, setImportantOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const seenKey = `feed-seen:${incidentId}`;
  const [seenSeq] = useState(() => Number(window.localStorage.getItem(seenKey) ?? 0));
  const listRef = useRef<HTMLDivElement>(null);
  const [scrolledAway, setScrolledAway] = useState(false);
  const [newestAtScroll, setNewestAtScroll] = useState(0);

  const site = useQuery({
    queryKey: ['site', siteId, incidentId],
    queryFn: () => getSite(siteId ?? '', incidentId, sessionToken),
    enabled: Boolean(siteId),
    staleTime: 300_000,
    retry: false,
  });
  const features: readonly SiteFeature[] = site.data?.features ?? [];

  const previousItems = useRef(new Map<string, FeedItem>());
  const items = useMemo(() => {
    const next = buildFeed(
      feed.events,
      { participants, drones, annotations, media, liveShares } as unknown as IncidentState,
      viewerParticipantId,
    ).map((entry) => {
      const previous = previousItems.current.get(entry.id);
      return previous && sameItem(previous, entry) ? previous : entry;
    });
    previousItems.current = new Map(next.map((entry) => [entry.id, entry]));
    return next;
    // feed.version changes whenever events are added.
  }, [feed.version, participants, drones, annotations, media, liveShares, viewerParticipantId]);
  const shown = useMemo(
    () => filterFeed(items, { filter, importantOnly, query }),
    [items, filter, importantOnly, query],
  );
  // Places are looked up once per item and site, not on every new page.
  const placeCache = useRef<{
    features: readonly SiteFeature[];
    places: Map<string, string | null>;
  }>({
    features,
    places: new Map(),
  });
  if (placeCache.current.features !== features)
    placeCache.current = { features, places: new Map() };
  const placeFor = (entry: FeedItem): string | null => {
    if (features.length === 0 || entry.lat === undefined || entry.lng === undefined) return null;
    const cached = placeCache.current.places.get(entry.id);
    if (cached !== undefined) return cached;
    const nearest = nearestSiteFeature(features, { lat: entry.lat, lng: entry.lng });
    const place = nearest ? describePhotoPlace(nearest) : null;
    placeCache.current.places.set(entry.id, place);
    return place;
  };
  const rowState = useMemo(
    () => ({ annotations, drones, media, participants }),
    [annotations, drones, media, participants],
  );
  const toggle = useCallback(
    (id: string) => setExpanded((current) => (current === id ? null : id)),
    [],
  );
  const newest = items[0]?.seq ?? 0;
  const loadOlderRef = useRef(feed.loadOlder);
  loadOlderRef.current = feed.loadOlder;
  const newestRef = useRef(newest);
  newestRef.current = newest;
  const firstSeenIndex = seenSeq > 0 ? shown.findIndex((entry) => entry.seq <= seenSeq) : -1;
  const newCount = scrolledAway ? items.filter((entry) => entry.seq > newestAtScroll).length : 0;

  // Remember what was looked at, for "New since you looked" next time.
  useEffect(() => {
    if (newest > 0) window.localStorage.setItem(seenKey, String(newest));
  }, [newest, seenKey]);

  // On a phone only the rows near the screen are rendered (collapsed rows have a fixed
  // height), so a long history does not grow the sheet's layer over the live map.
  const windowed = compact;
  const [window_, setWindow] = useState({ start: 0, end: 40 });
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let container: HTMLElement | null = list;
    while (container && container !== document.body) {
      const overflow = getComputedStyle(container).overflowY;
      if (
        (overflow === 'auto' || overflow === 'scroll') &&
        container.scrollHeight > container.clientHeight
      )
        break;
      container = container.parentElement;
    }
    const scroller = container && container !== document.body ? container : null;
    let frame = 0;
    const update = () => {
      frame = 0;
      const viewTop = scroller ? scroller.getBoundingClientRect().top : 0;
      const viewHeight = scroller ? scroller.clientHeight : window.innerHeight;
      const listTop = list.getBoundingClientRect().top;
      const away = viewTop - listTop > 160;
      setScrolledAway((current) => {
        if (current !== away && away) setNewestAtScroll(newestRef.current);
        return away;
      });
      // Infinite scroll: fetch the previous page once the end of the list is near the
      // visible area (measured here rather than with an observer, because the sheet
      // clips the last pixels of its content).
      const viewBottom = viewTop + viewHeight;
      if (list.getBoundingClientRect().bottom - viewBottom < 800) loadOlderRef.current();
      if (!windowed) return;
      const above = Math.max(0, viewTop - listTop);
      const start = Math.max(0, Math.floor(above / COMPACT_ROW_PX) - 10);
      const end = start + Math.ceil(viewHeight / COMPACT_ROW_PX) + 20;
      setWindow((current) =>
        current.start === start && current.end === end ? current : { start, end },
      );
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    (scroller ?? window).addEventListener('scroll', onScroll, { passive: true });
    update();
    return () => {
      (scroller ?? window).removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [windowed, feed.loaded, feed.hasOlder, feed.loadingOlder, shown.length]);
  const visibleRows = windowed ? shown.slice(window_.start, window_.end) : shown;

  return (
    <section
      className={`panel-section feed-panel incident-feed ${compact ? 'compact' : ''}`}
      data-incident-feed
    >
      <div className="panel-section-heading">
        <div>
          <h2>Incident feed</h2>
          <span className="panel-subtitle">Everything, newest first</span>
        </div>
        {firstSeenIndex > 0 && <span className="feed-unread">{firstSeenIndex} NEW</span>}
      </div>
      <div className="feed-controls">
        <div className="feed-filters" role="group" aria-label="Feed filter">
          {FEED_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              className="filter-chip"
              aria-pressed={filter === value}
              data-feed-filter={value}
              onClick={() => setFilter(value)}
            >
              {FEED_FILTER_LABELS[value]}
            </button>
          ))}
          <label className="feed-important">
            <input
              type="checkbox"
              checked={importantOnly}
              onChange={(event) => setImportantOnly(event.target.checked)}
            />
            Only important
          </label>
        </div>
        <input
          type="search"
          className="feed-search"
          aria-label="Search the feed"
          placeholder="Search text, name, callsign…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {scrolledAway && newCount > 0 && (
        <button
          type="button"
          className="feed-jump"
          onClick={() => {
            const list = listRef.current;
            if (list && list.scrollHeight > list.clientHeight)
              list.scrollTo({ top: 0, behavior: 'smooth' });
            else list?.scrollIntoView({ block: 'start', behavior: 'smooth' });
            setScrolledAway(false);
          }}
        >
          Jump to latest ({newCount} new)
        </button>
      )}
      <div className="feed-list" ref={listRef} data-feed-count={shown.length}>
        {pinned}
        {feed.loaded && shown.length === 0 && <p className="annotation-help">Nothing here yet.</p>}
        {windowed && <div style={{ height: window_.start * COMPACT_ROW_PX }} aria-hidden="true" />}
        {visibleRows.map((entry, offset) => {
          const index = window_.start + offset;
          return (
            <div key={entry.id} className="feed-entry">
              {index === firstSeenIndex && (
                <div className="feed-new-line" role="separator" data-feed-new-line>
                  New since you looked
                </div>
              )}
              <FeedRow
                entry={entry}
                now={now}
                place={compact && expanded !== entry.id ? null : placeFor(entry)}
                compact={compact}
                expanded={expanded === entry.id}
                onToggle={toggle}
                state={rowState}
                incidentId={incidentId}
                sessionToken={sessionToken}
              />
            </div>
          );
        })}
        {windowed && (
          <div
            style={{ height: Math.max(0, shown.length - window_.end) * COMPACT_ROW_PX }}
            aria-hidden="true"
          />
        )}
        <div className="feed-sentinel" data-feed-has-older={feed.hasOlder ? 'true' : 'false'}>
          {feed.loadingOlder
            ? 'Loading earlier items…'
            : feed.hasOlder
              ? ''
              : feed.loaded
                ? 'Start of the incident'
                : ''}
        </div>
      </div>
    </section>
  );
}
