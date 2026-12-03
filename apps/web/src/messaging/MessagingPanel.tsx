import {
  QUICK_REPLIES,
  URGENT_MAX_CHARS,
  URGENT_TEMPLATES,
  callsignRefs,
  groupId,
  type Audience,
  type IncidentState,
  type MediaRef,
  type Message,
  type MessageContext,
  type MessageTag,
} from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { getMediaUrl, getSite } from '../api';
import { annotationPoint } from '../annotations/annotationModel';
import { Icon } from '../components/Icon';
import { setGroundPick } from '../components/liveViewSelection';
import { focusMap } from '../map/mapFocus';
import { useRealtimeStore } from '../realtime';
import {
  NORMAL_MESSAGE_MAX,
  audienceForKey,
  conversationKey,
  conversationsFor,
  isUnread,
} from './conversations';
import { truncateForField } from './voice';
import { VoiceNotePlayer, VoiceRecordButton } from './VoiceNotes';

export interface MessageSendInput {
  audience: Audience;
  body: string;
  urgent: boolean;
  context?: MessageContext;
  attachments: MediaRef[];
  tag?: MessageTag;
  replyTo?: string;
}

const AUTOPLAY_KEY = 'autoplay-voice-orders';

function readAutoplay(): boolean {
  return window.localStorage.getItem(AUTOPLAY_KEY) === 'on';
}

const READ_AFTER_MS = 1_000;

function mapCentre(): { lat: number; lng: number } | null {
  const canvas = document.querySelector('.incident-map-canvas') as
    | (HTMLElement & { map?: { getCenter?: () => { lat: number; lng: number } } })
    | null;
  const centre = canvas?.map?.getCenter?.();
  return centre ? { lat: centre.lat, lng: centre.lng } : null;
}

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? '')
      .join('') || 'R'
  );
}

function time(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Marks a message read once it has been on screen for a second. */
function useReadWhenVisible(enabled: boolean, onRead: () => void) {
  const ref = useRef<HTMLElement>(null);
  const done = useRef(false);
  const readRef = useRef(onRead);
  readRef.current = onRead;
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element || done.current || typeof IntersectionObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new IntersectionObserver(
      ([entry]) => {
        // Read = most of it, or at least a few lines of it, on screen.
        const visible =
          entry?.isIntersecting &&
          (entry.intersectionRatio >= 0.5 || entry.intersectionRect.height >= 60) &&
          !document.hidden;
        if (visible) {
          timer ??= setTimeout(() => {
            done.current = true;
            readRef.current();
            observer.disconnect();
          }, READ_AFTER_MS);
        } else if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [enabled]);
  return ref;
}

function MessageRow({
  message,
  state,
  viewerId,
  incidentId,
  sessionToken,
  onRead,
  onAck,
  onQuickReply,
  compact = false,
  autoPlayVoice = false,
}: {
  message: Message;
  state: IncidentState;
  viewerId?: string;
  incidentId: string;
  sessionToken: string | null;
  onRead: (messageId: string) => void;
  onAck: (messageId: string) => void;
  onQuickReply: (message: Message, reply: string) => void;
  compact?: boolean;
  autoPlayVoice?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const sender = state.participants[message.from];
  const senderName = sender?.displayName ?? 'Responder';
  const unread = isUnread(state, message, viewerId);
  const ref = useReadWhenVisible(unread, () => onRead(message.id));
  const receipts = Object.values(state.receipts[message.id] ?? {});
  const mine = message.from === viewerId;
  const replies = Object.values(state.messages)
    .filter((item) => item.replyTo === message.id && item.tag === 'quick_reply')
    .sort((left, right) => left.createdAt - right.createdAt);
  const myReplies = replies.filter((item) => item.from === viewerId).map((item) => item.body);
  const audienceSize = message.recipients?.length;
  const acked = viewerId ? state.receipts[message.id]?.[viewerId]?.ackedAt : undefined;
  const refs = callsignRefs(message.body)
    .map((callsign) =>
      Object.values(state.annotations).find(
        (annotation) => annotation.callsign === callsign && annotation.status === 'active',
      ),
    )
    .filter((annotation): annotation is NonNullable<typeof annotation> => Boolean(annotation));
  const pinLat = message.context?.lat;
  const pinLng = message.context?.lng;

  async function openMedia(media: MediaRef) {
    if (!sessionToken) return;
    const { url } = await getMediaUrl(incidentId, media.id, 'original', sessionToken);
    window.open(url, '_blank', 'noopener');
  }

  return (
    <article
      className={`message-row ${unread ? 'message-unread' : ''}`}
      ref={ref}
      data-message-id={message.id}
    >
      <span className="avatar avatar-small avatar-teal">{initials(senderName)}</span>
      <div className="message-body">
        <div className="message-meta">
          <strong>{senderName}</strong>
          {(sender?.role === 'operator' || sender?.organization === 'Cockpit') && <span className="message-team-pill">Drone team</span>}
          {message.priority === 'urgent' && <span className="message-urgent-pill">URGENT</span>}
          <time>{time(message.createdAt)}</time>
        </div>
        {message.audience.type !== 'all' && (
          <small className="message-audience">To {message.audienceLabel ?? 'a group'}</small>
        )}
        {compact && !expanded && truncateForField(message.body).truncated ? (
          <p className="message-text-big">
            {truncateForField(message.body).text}{' '}
            <button type="button" className="text-button" onClick={() => setExpanded(true)}>
              more
            </button>
          </p>
        ) : (
          <p className={compact ? 'message-text-big' : undefined}>{message.body}</p>
        )}
        {message.attachments
          .filter((media) => media.kind === 'voice')
          .map((media) => (
            <VoiceNotePlayer
              key={media.id}
              media={media}
              incidentId={incidentId}
              sessionToken={sessionToken}
              autoPlay={autoPlayVoice}
            />
          ))}
        <div className="message-chips">
          {refs.map((annotation) => (
            <button
              key={annotation.id}
              type="button"
              className="message-chip"
              data-chip="annotation"
              data-callsign={annotation.callsign}
              onClick={() => {
                const point = annotationPoint(annotation);
                focusMap({ lat: point.lat, lng: point.lng, zoom: 17, annotationId: annotation.id });
              }}
            >
              <Icon name="mapPin" size={13} /> {annotation.callsign} · {annotation.label}
            </button>
          ))}
          {pinLat !== undefined && pinLng !== undefined && (
            <button
              type="button"
              className="message-chip message-pin"
              aria-label="Open location pin"
              data-chip="location"
              onClick={() => {
                setGroundPick({
                  lat: pinLat,
                  lng: pinLng,
                  droneId: message.context?.droneId ?? message.id,
                  label: message.body,
                });
                focusMap({ lat: pinLat, lng: pinLng, zoom: 18 });
              }}
            >
              Location pin
            </button>
          )}
          {message.attachments.filter((media) => media.kind !== 'voice').map((media) => (
            <button
              key={media.id}
              type="button"
              className="message-chip"
              data-chip={media.kind}
              onClick={() => void openMedia(media)}
            >
              <Icon name="camera" size={13} /> {media.kind === 'snapshot' ? 'Drone view' : 'Photo'}{' '}
              {time(media.capturedAt)}
            </button>
          ))}
        </div>
        {replies.length > 0 && (
          <ul className="quick-reply-list" data-quick-replies>
            {replies.map((reply) => (
              <li key={reply.id} data-reply-from={state.participants[reply.from]?.displayName ?? 'Someone'}>
                <strong>{state.participants[reply.from]?.displayName ?? 'Someone'}</strong>: {reply.body}{' '}
                <time>{time(reply.createdAt)}</time>
              </li>
            ))}
          </ul>
        )}
        {!mine && message.tag !== 'quick_reply' && message.tag !== 'status' && (
          <div className="quick-replies" role="group" aria-label="Quick replies">
            {QUICK_REPLIES.map((reply) => (
              <button
                key={reply}
                type="button"
                className="quick-reply"
                aria-pressed={myReplies.includes(reply)}
                onClick={() => onQuickReply(message, reply)}
              >
                {reply}
              </button>
            ))}
          </div>
        )}
        {mine && audienceSize !== undefined && (
          <small className="message-receipts" data-receipts>
            Delivered {receipts.filter((receipt) => receipt.deliveredAt !== undefined).length}/{audienceSize} · Read{' '}
            {receipts.filter((receipt) => receipt.readAt !== undefined).length}/{audienceSize}
            {message.requiresAck
              ? ` · Acknowledged ${receipts.filter((receipt) => receipt.ackedAt !== undefined).length}/${audienceSize}`
              : ''}
          </small>
        )}
        {!mine && message.requiresAck && !acked && (
          <button type="button" className="button button-primary" onClick={() => onAck(message.id)}>
            Acknowledge
          </button>
        )}
      </div>
    </article>
  );
}

function AudiencePicker({
  state,
  viewerId,
  incidentId,
  siteId,
  sessionToken,
  onPick,
  onCreateGroup,
  onClose,
}: {
  state: IncidentState;
  viewerId?: string;
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  onPick: (audience: Audience) => void;
  onCreateGroup: (name: string, memberIds: string[]) => void;
  onClose: () => void;
}) {
  const site = useQuery({
    queryKey: ['site', siteId, incidentId],
    queryFn: () => getSite(siteId ?? '', incidentId, sessionToken),
    enabled: Boolean(siteId),
    staleTime: 300_000,
    retry: false,
  });
  const [place, setPlace] = useState('');
  const [radius, setRadius] = useState('100');
  const [groupName, setGroupName] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const people = Object.values(state.participants).filter(
    (participant) => participant.id !== viewerId && participant.leftAt === undefined,
  );
  const orgs = [...new Set(people.map((participant) => participant.organization).filter(Boolean))].sort();
  const teams = [...new Set(people.flatMap((participant) => (participant.team ? [participant.team] : [])))].sort();
  const zones = Object.values(state.annotations).filter(
    (annotation) => annotation.status === 'active' && annotation.geometry.type === 'Polygon',
  );
  const features = site.data?.features ?? [];
  return (
    <section className="audience-picker" aria-label="Choose who to message" data-audience-picker>
      <header className="annotation-composer-head">
        <h3>New message to…</h3>
        <button type="button" className="text-button" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="audience-options">
        <strong>Person</strong>
        {people.map((participant) => (
          <button
            key={participant.id}
            type="button"
            className="filter-chip"
            data-audience-person={participant.displayName}
            onClick={() => onPick({ type: 'direct', participantIds: [participant.id] })}
          >
            {participant.displayName}
          </button>
        ))}
        <strong>Organisation</strong>
        {orgs.map((org) => (
          <button key={org} type="button" className="filter-chip" onClick={() => onPick({ type: 'group', groupId: groupId('org', org) })}>
            {org}
          </button>
        ))}
        {teams.length > 0 && <strong>Team</strong>}
        {teams.map((team) => (
          <button key={team} type="button" className="filter-chip" onClick={() => onPick({ type: 'group', groupId: groupId('team', team) })}>
            {team}
          </button>
        ))}
        {zones.length > 0 && <strong>People inside a zone</strong>}
        {zones.map((zone) => (
          <button
            key={zone.id}
            type="button"
            className="filter-chip"
            onClick={() => onPick({ type: 'area', annotationId: zone.id })}
          >
            {zone.callsign ?? zone.label}
          </button>
        ))}
      </div>
      <form
        className="audience-near"
        aria-label="People near a place"
        onSubmit={(event) => {
          event.preventDefault();
          const feature = features.find((item) => item.properties.label === place);
          const metres = Number(radius);
          if (!feature || !(metres > 0)) return;
          const geometry = feature.geometry;
          const point =
            geometry.type === 'Point'
              ? { lng: geometry.coordinates[0], lat: geometry.coordinates[1] }
              : (() => {
                  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0]! : geometry.coordinates;
                  const pts = ring.slice(0, geometry.type === 'Polygon' ? -1 : undefined);
                  return {
                    lng: pts.reduce((sum, p) => sum + p[0], 0) / pts.length,
                    lat: pts.reduce((sum, p) => sum + p[1], 0) / pts.length,
                  };
                })();
          onPick({ type: 'radius', lat: point.lat, lng: point.lng, radiusM: metres, label: `within ${metres} m of ${place}` });
        }}
      >
        <strong>People near a place</strong>
        <select id="audience-place" value={place} onChange={(event) => setPlace(event.target.value)}>
          <option value="">Choose a place</option>
          {features.map((feature) => (
            <option key={feature.properties.label} value={feature.properties.label}>
              {feature.properties.label}
            </option>
          ))}
        </select>
        <input
          id="audience-radius"
          inputMode="numeric"
          value={radius}
          aria-label="Radius in metres"
          onChange={(event) => setRadius(event.target.value.replace(/[^0-9]/g, ''))}
        />
        <button type="submit" className="button button-secondary" disabled={!place}>
          Message them
        </button>
      </form>
      <form
        className="audience-group"
        aria-label="New group"
        onSubmit={(event) => {
          event.preventDefault();
          if (!groupName.trim() || members.length === 0) return;
          onCreateGroup(groupName.trim(), members);
        }}
      >
        <strong>New group</strong>
        <input
          id="group-name"
          placeholder="Group name"
          value={groupName}
          maxLength={60}
          onChange={(event) => setGroupName(event.target.value)}
        />
        <div className="audience-options">
          {people.map((participant) => (
            <button
              key={participant.id}
              type="button"
              className="filter-chip"
              aria-pressed={members.includes(participant.id)}
              onClick={() =>
                setMembers((current) =>
                  current.includes(participant.id)
                    ? current.filter((id) => id !== participant.id)
                    : [...current, participant.id],
                )
              }
            >
              {participant.displayName}
            </button>
          ))}
        </div>
        <button type="submit" className="button button-secondary">
          Create group
        </button>
      </form>
    </section>
  );
}

export function MessagingPanel({
  incidentId,
  siteId,
  sessionToken,
  viewerParticipantId,
  canSendUrgent = false,
  prefill,
  onSend,
  onRead,
  onAck,
  onCreateGroup,
  compact = false,
}: {
  incidentId: string;
  siteId?: string;
  sessionToken: string | null;
  viewerParticipantId?: string;
  canSendUrgent?: boolean;
  prefill?: { text: string; token: number } | null;
  onSend: (input: MessageSendInput) => Promise<void>;
  onRead: (messageId: string) => void;
  onAck: (messageId: string) => void;
  onCreateGroup: (name: string, memberIds: string[]) => Promise<string | null>;
  /** Field phones: the latest three items, big type, long messages cut at 140 characters. */
  compact?: boolean;
}) {
  const state = useRealtimeStore((store) => store.incidentState);
  const [autoplay, setAutoplay] = useState(readAutoplay);
  const [mountedAt] = useState(() => Date.now());
  const commandStatuses = useRealtimeStore((store) => store.commandStatuses);
  const [conversation, setConversation] = useState('all');
  const [pickedAudience, setPickedAudience] = useState<Audience | null>(null);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [context, setContext] = useState<MessageContext | null>(null);
  const [attachments, setAttachments] = useState<MediaRef[]>([]);
  useEffect(() => {
    if (prefill) setDraft(prefill.text);
  }, [prefill]);

  const conversations = useMemo(() => conversationsFor(state, viewerParticipantId), [state, viewerParticipantId]);
  const messages = Object.values(state.messages)
    .filter((message) => conversationKey(message, viewerParticipantId) === conversation)
    .sort((left, right) => left.createdAt - right.createdAt);
  const pending = Object.values(commandStatuses)
    .filter((command) => {
      if (command.type !== 'message.send') return false;
      if (Object.values(state.messages).some((message) => message.clientId === command.clientId)) return false;
      const audience = (command.payload as { audience?: Audience }).audience;
      return audience
        ? conversationKey({ audience, from: viewerParticipantId ?? '' } as Message, viewerParticipantId) === conversation
        : conversation === 'all';
    })
    .sort((left, right) => left.createdAt - right.createdAt);
  const current = conversations.find((item) => item.key === conversation);
  const audience = pickedAudience ?? current?.audience ?? audienceForKey(conversation, messages);
  const max = urgent && canSendUrgent ? URGENT_MAX_CHARS : NORMAL_MESSAGE_MAX;
  const hashQuery = /(^|\s)#([A-Z]?-?\d{0,4})$/i.exec(draft)?.[2];
  const suggestions =
    hashQuery !== undefined
      ? Object.values(state.annotations)
          .filter(
            (annotation) =>
              annotation.status === 'active' &&
              annotation.callsign?.toUpperCase().startsWith(hashQuery.toUpperCase()),
          )
          .slice(0, 6)
      : [];
  const latestDroneView = Object.values(state.media)
    .filter((media) => media.kind === 'snapshot' && state.drones[media.sharedBy])
    .sort((left, right) => right.capturedAt - left.capturedAt)[0];
  const myLatestPhoto = Object.values(state.media)
    .filter((media) => media.kind === 'photo' && media.sharedBy === viewerParticipantId)
    .sort((left, right) => right.capturedAt - left.capturedAt)[0];
  const me = viewerParticipantId ? state.participants[viewerParticipantId] : undefined;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = draft.trim();
    if (!body || body.length > max) return;
    const isUrgent = canSendUrgent && urgent;
    setDraft('');
    setUrgent(false);
    setContext(null);
    setAttachments([]);
    if (pickedAudience) {
      setConversation(conversationKey({ audience: pickedAudience, from: viewerParticipantId ?? '' } as Message, viewerParticipantId));
      setPickedAudience(null);
    }
    void onSend({
      audience,
      body,
      urgent: isUrgent,
      ...(context ? { context } : {}),
      attachments,
    });
  }

  return (
    <section className="panel-section messages-panel">
      <div className="panel-section-heading">
        <div>
          <h2>Messages</h2>
          <span className="panel-subtitle" data-conversation-title>
            {pickedAudience ? 'New message' : (current?.title ?? 'Incident channel')}
          </span>
        </div>
        <button type="button" className="text-button" onClick={() => setPicking(true)}>
          New
        </button>
      </div>
      {compact && (
        <label className="autoplay-toggle">
          <input
            type="checkbox"
            checked={autoplay}
            onChange={(event) => {
              window.localStorage.setItem(AUTOPLAY_KEY, event.target.checked ? 'on' : 'off');
              setAutoplay(event.target.checked);
            }}
          />
          Auto-play voice orders
        </label>
      )}
      <div className="conversation-tabs" role="tablist" aria-label="Conversations">
        {conversations.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={conversation === item.key && !pickedAudience}
            className="filter-chip"
            data-conversation={item.key}
            onClick={() => {
              setPickedAudience(null);
              setConversation(item.key);
            }}
          >
            {item.title}
            {item.unread > 0 && (
              <span className="conversation-unread" data-unread={item.unread}>
                {item.unread}
              </span>
            )}
          </button>
        ))}
      </div>
      {picking && (
        <AudiencePicker
          state={state}
          {...(viewerParticipantId ? { viewerId: viewerParticipantId } : {})}
          incidentId={incidentId}
          {...(siteId ? { siteId } : {})}
          sessionToken={sessionToken}
          onClose={() => setPicking(false)}
          onPick={(next) => {
            setPickedAudience(next);
            setPicking(false);
          }}
          onCreateGroup={(name, memberIds) => {
            void onCreateGroup(name, memberIds).then((id) => {
              if (id) {
                setPickedAudience({ type: 'group', groupId: groupId('custom', id) });
                setPicking(false);
              }
            });
          }}
        />
      )}
      <div className="message-list">
        {(compact ? messages.slice(-3) : messages).map((message) => {
          const senderRole = state.participants[message.from]?.role;
          const isOrder = senderRole === 'owner' || senderRole === 'commander' || message.priority === 'urgent';
          return (
            <MessageRow
              key={message.id}
              message={message}
              state={state}
              {...(viewerParticipantId ? { viewerId: viewerParticipantId } : {})}
              incidentId={incidentId}
              sessionToken={sessionToken}
              onRead={onRead}
              onAck={onAck}
              onQuickReply={(original, reply) =>
                void onSend({
                  audience: { type: 'direct', participantIds: [original.from] },
                  body: reply,
                  urgent: false,
                  attachments: [],
                  tag: 'quick_reply',
                  replyTo: original.id,
                })
              }
              compact={compact}
              autoPlayVoice={
                autoplay && isOrder && message.from !== viewerParticipantId && message.createdAt >= mountedAt - 5_000
              }
            />
          );
        })}
        {pending.map((command) => (
          <article className="message-row" key={command.clientId}>
            <span className="avatar avatar-small avatar-violet">ME</span>
            <div className="message-body">
              <div className="message-meta">
                <strong>You</strong>
                <time>{command.status === 'sending' ? 'Sending…' : 'Sent'}</time>
              </div>
              <p>{(command.payload as { body?: string }).body ?? ''}</p>
            </div>
          </article>
        ))}
      </div>
      {(context || attachments.length > 0) && (
        <div className="message-chips message-draft-chips">
          {context && (
            <button type="button" className="message-chip" onClick={() => setContext(null)}>
              {context.annotationId ? 'Map point' : 'Location'} ✕
            </button>
          )}
          {attachments.map((media) => (
            <button
              key={media.id}
              type="button"
              className="message-chip"
              onClick={() => setAttachments((list) => list.filter((item) => item.id !== media.id))}
            >
              {media.kind === 'snapshot' ? 'Drone view' : 'Photo'} ✕
            </button>
          ))}
        </div>
      )}
      <div className="message-context-buttons" role="group" aria-label="Attach context">
        <button
          type="button"
          className="text-button"
          disabled={!me?.position}
          onClick={() => me?.position && setContext({ lat: me.position.lat, lng: me.position.lng })}
        >
          My location
        </button>
        <button
          type="button"
          className="text-button"
          onClick={() => {
            const centre = mapCentre();
            if (centre) setContext({ lat: centre.lat, lng: centre.lng });
          }}
        >
          Map point
        </button>
        <button
          type="button"
          className="text-button"
          disabled={!latestDroneView}
          data-attach="drone-view"
          onClick={() => latestDroneView && setAttachments((list) => [...list.filter((item) => item.id !== latestDroneView.id), stripMedia(latestDroneView)])}
        >
          Drone view
        </button>
        <button
          type="button"
          className="text-button"
          disabled={!myLatestPhoto}
          onClick={() => myLatestPhoto && setAttachments((list) => [...list.filter((item) => item.id !== myLatestPhoto.id), stripMedia(myLatestPhoto)])}
        >
          My photo
        </button>
      </div>
      {suggestions.length > 0 && (
        <div className="message-suggestions" role="listbox" aria-label="Annotations">
          {suggestions.map((annotation) => (
            <button
              key={annotation.id}
              type="button"
              role="option"
              aria-selected="false"
              className="filter-chip"
              onClick={() => setDraft((text) => text.replace(/#[A-Z]?-?\d{0,4}$/i, `#${annotation.callsign} `))}
            >
              #{annotation.callsign} {annotation.label}
            </button>
          ))}
        </div>
      )}
      {canSendUrgent && urgent && (
        <div className="urgent-templates" role="group" aria-label="Urgent order templates">
          {URGENT_TEMPLATES.map((template) => (
            <button key={template} type="button" className="filter-chip urgent-template" onClick={() => setDraft(template)}>
              {template}
            </button>
          ))}
        </div>
      )}
      <form className="message-composer" onSubmit={submit}>
        <label className="sr-only" htmlFor="quick-message">
          Write a message
        </label>
        <input
          id="quick-message"
          placeholder={`Message ${pickedAudience ? 'them' : (current?.title ?? 'incident')}…`}
          value={draft}
          maxLength={max}
          onChange={(event) => setDraft(event.target.value)}
          required
        />
        {canSendUrgent && (
          <button
            type="button"
            className={`message-urgent-toggle ${urgent ? 'active' : ''}`}
            aria-pressed={urgent}
            aria-label="Mark message urgent"
            onClick={() => setUrgent((value) => !value)}
          >
            Urgent
          </button>
        )}
        <VoiceRecordButton
          incidentId={incidentId}
          sessionToken={sessionToken}
          onRecorded={(media) =>
            onSend({
              audience,
              body: media.transcript ? `Voice note: ${media.transcript}`.slice(0, 500) : 'Voice note',
              urgent: false,
              attachments: [media],
              tag: 'voice',
            })
          }
        />
        <button type="submit" className="send-button" aria-label="Send message">
          <Icon name="send" size={17} />
        </button>
      </form>
      {draft.length > max - 50 && (
        <small className="message-count">
          {draft.length}/{max}
        </small>
      )}
    </section>
  );
}

function stripMedia(media: MediaRef & { incidentId?: string; sharedBy?: string; sharedAt?: number }): MediaRef {
  const { incidentId: _incidentId, sharedBy: _sharedBy, sharedAt: _sharedAt, ...rest } = media;
  void [_incidentId, _sharedBy, _sharedAt];
  return rest;
}
