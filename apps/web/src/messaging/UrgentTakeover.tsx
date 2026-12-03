import { haversineMeters, messageIsFor, type Message } from '@lir/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRealtimeStore } from '../realtime';

const VIBRATION = [600, 200, 600, 200, 600];
const REPEAT_MS = 2_400;

let audioContext: AudioContext | null = null;

/**
 * Browsers only allow sound after a user gesture: the first tap after joining
 * creates (and resumes) the audio context the alert tone uses later.
 */
export function unlockAlertAudio(): void {
  const AudioCtor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return;
  audioContext ??= new AudioCtor();
  void audioContext.resume().catch(() => undefined);
}

function beep(): void {
  const context = audioContext;
  if (!context || context.state !== 'running') return;
  const start = context.currentTime;
  for (const [offset, frequency] of [
    [0, 880],
    [0.35, 660],
    [0.7, 880],
  ] as const) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'square';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start + offset);
    gain.gain.exponentialRampToValueAtTime(0.4, start + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + 0.3);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(start + offset);
    oscillator.stop(start + offset + 0.32);
  }
}

/** The urgent orders this person still has to acknowledge, oldest first. */
export function useUrgentQueue(selfId: string | undefined, acknowledged: ReadonlySet<string>): Message[] {
  const state = useRealtimeStore((store) => store.incidentState);
  const pending = useRealtimeStore((store) => store.pendingUrgent);
  return useMemo(() => {
    if (!selfId) return [];
    const byId = new Map<string, Message>();
    for (const message of [...Object.values(pending), ...Object.values(state.messages)]) {
      if (message.priority !== 'urgent' || !message.requiresAck || message.from === selfId) continue;
      if (acknowledged.has(message.id) || state.receipts[message.id]?.[selfId]?.ackedAt !== undefined) continue;
      // Pushed orders were already checked by the server; stored ones are checked here.
      if (!pending[message.id] && !messageIsFor(state, message, selfId)) continue;
      byId.set(message.id, message);
    }
    return [...byId.values()].sort((left, right) => left.createdAt - right.createdAt);
  }, [acknowledged, pending, selfId, state]);
}

/**
 * The full-screen red takeover for an urgent order. It cannot be dismissed:
 * Escape, the back button and taps outside do nothing; only ACKNOWLEDGE ends it.
 */
export function UrgentTakeover({
  selfParticipantId,
  incidentTitle,
  onSeen,
  onAcknowledge,
}: {
  selfParticipantId?: string;
  incidentTitle?: string;
  onSeen: (message: Message) => void;
  onAcknowledge: (message: Message) => void;
}) {
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(new Set());
  const queue = useUrgentQueue(selfParticipantId, acknowledged);
  const message = queue[0];
  const participants = useRealtimeStore((store) => store.incidentState.participants);
  const escalations = useRealtimeStore((store) => store.incidentState.escalations);
  const nudge = useRealtimeStore((store) => store.urgentNudge);
  const acknowledgeRef = useRef<HTMLButtonElement>(null);
  const seen = useRef(new Set<string>());
  const seenCallback = useRef(onSeen);
  seenCallback.current = onSeen;
  const escalatedForMe = message
    ? (escalations[message.id] ?? []).filter((item) => selfParticipantId && item.participantIds.includes(selfParticipantId)).length
    : 0;

  useEffect(() => {
    const unlock = () => unlockAlertAudio();
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  // Seen once it is on screen.
  useEffect(() => {
    if (!message || seen.current.has(message.id)) return;
    seen.current.add(message.id);
    seenCallback.current(message);
  }, [message]);

  // Vibrate and sound until acknowledged; an escalation starts it again at once.
  useEffect(() => {
    if (!message) return;
    const alert = () => {
      navigator.vibrate?.(VIBRATION);
      beep();
    };
    alert();
    const timer = window.setInterval(alert, REPEAT_MS);
    acknowledgeRef.current?.focus();
    return () => {
      window.clearInterval(timer);
      navigator.vibrate?.(0);
    };
  }, [message, nudge, escalatedForMe]);

  // Nothing but ACKNOWLEDGE closes it.
  useEffect(() => {
    if (!message) return;
    const blockKeys = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Esc' || event.key === 'BrowserBack') {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    const holdHistory = () => window.history.pushState({ urgent: message.id }, '');
    holdHistory();
    window.addEventListener('keydown', blockKeys, true);
    window.addEventListener('popstate', holdHistory);
    return () => {
      window.removeEventListener('keydown', blockKeys, true);
      window.removeEventListener('popstate', holdHistory);
    };
  }, [message]);

  if (!message) return null;
  const sender = participants[message.from]?.displayName ?? 'Command';
  const time = new Date(message.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

  return (
    <div
      className="urgent-overlay urgent-takeover"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="urgent-order"
      data-urgent-takeover={message.id}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
    >
      <div className="urgent-takeover-body">
        <p className="eyebrow">URGENT ORDER{queue.length > 1 ? ` · 1 of ${queue.length}` : ''}</p>
        <h2 id="urgent-order" className="urgent-takeover-text">
          {message.body}
        </h2>
        <p>
          From {sender} · {time}
          {incidentTitle ? ` · ${incidentTitle}` : ''}
        </p>
        {message.context?.lat !== undefined && message.context.lng !== undefined && (
          <p
            className="urgent-takeover-location"
            data-urgent-location={`${message.context.lat.toFixed(6)},${message.context.lng.toFixed(6)}`}
          >
            {(() => {
              const place = { lat: message.context.lat, lng: message.context.lng };
              const mine = selfParticipantId ? participants[selfParticipantId]?.position : undefined;
              return mine
                ? `Location: ${Math.round(haversineMeters(mine, place))} m from you`
                : `Location: ${place.lat.toFixed(5)}, ${place.lng.toFixed(5)}`;
            })()}
          </p>
        )}
        {escalatedForMe > 0 && (
          <p className="urgent-takeover-reminder" data-urgent-escalated={escalatedForMe}>
            Command is waiting for your acknowledgement.
          </p>
        )}
        {'speechSynthesis' in window && (
          <button
            type="button"
            className="button button-light"
            onClick={() => {
              window.speechSynthesis.cancel();
              window.speechSynthesis.speak(new SpeechSynthesisUtterance(`Urgent order from ${sender}. ${message.body}`));
            }}
          >
            Read aloud
          </button>
        )}
        <button
          ref={acknowledgeRef}
          type="button"
          className="urgent-acknowledge"
          onClick={() => {
            setAcknowledged((current) => new Set([...current, message.id]));
            navigator.vibrate?.(0);
            onAcknowledge(message);
          }}
        >
          ACKNOWLEDGE
        </button>
      </div>
    </div>
  );
}
