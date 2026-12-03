import type { MediaRef } from '@lir/shared';
import { useEffect, useRef, useState } from 'react';
import { getMediaUrl, uploadVoiceNote } from '../api';
import { Icon } from '../components/Icon';
import { VOICE_MAX_MS, formatDuration, pickVoiceMime, toWaveform } from './voice';

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  start: () => void;
  stop: () => void;
};

function speechRecognition(): SpeechRecognitionLike | null {
  const Ctor =
    (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike }).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition;
  if (!Ctor) return null;
  try {
    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = navigator.language || 'en-US';
    return recognition;
  } catch {
    return null;
  }
}

interface Recording {
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: Blob[];
  startedAt: number;
  levels: number[];
  timer: number;
  meter: number;
  audio: AudioContext | null;
  recognition: SpeechRecognitionLike | null;
  transcript: string[];
}

/**
 * Push-to-talk: hold to record (up to 30 s), release to send. The recording,
 * a waveform and (where the browser can) a transcript go up with the media
 * pipeline, then the reference is sent as a message.
 */
export function VoiceRecordButton({
  incidentId,
  sessionToken,
  onRecorded,
}: {
  incidentId: string;
  sessionToken: string | null;
  onRecorded: (media: MediaRef) => Promise<void>;
}) {
  const [mime] = useState(() => pickVoiceMime());
  const [state, setState] = useState<'idle' | 'recording' | 'uploading' | 'error'>('idle');
  const [elapsed, setElapsed] = useState(0);
  const recording = useRef<Recording | null>(null);

  async function start() {
    if (!mime || recording.current || !sessionToken) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunks.push(event.data);
      };
      let audio: AudioContext | null = null;
      const levels: number[] = [];
      let meter = 0;
      try {
        audio = new AudioContext();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 512;
        audio.createMediaStreamSource(stream).connect(analyser);
        const buffer = new Float32Array(analyser.fftSize);
        meter = window.setInterval(() => {
          analyser.getFloatTimeDomainData(buffer);
          let sum = 0;
          for (const value of buffer) sum += value * value;
          levels.push(Math.sqrt(sum / buffer.length));
        }, 100);
      } catch {
        audio = null;
      }
      const recognition = speechRecognition();
      const transcript: string[] = [];
      if (recognition) {
        recognition.onresult = (event) => {
          for (const result of Array.from(event.results)) {
            if (result.isFinal && result[0]) transcript.push(result[0].transcript.trim());
          }
        };
        try {
          recognition.start();
        } catch {
          // Recognition unavailable (no network, permission): no transcript.
        }
      }
      recorder.start(250);
      const startedAt = performance.now();
      const timer = window.setInterval(() => {
        const ms = performance.now() - startedAt;
        setElapsed(ms);
        if (ms >= VOICE_MAX_MS) void stop();
      }, 200);
      recording.current = { recorder, stream, chunks, startedAt, levels, timer, meter, audio, recognition, transcript };
      setElapsed(0);
      setState('recording');
      navigator.vibrate?.(30);
    } catch {
      setState('error');
    }
  }

  async function stop() {
    const current = recording.current;
    if (!current) return;
    recording.current = null;
    window.clearInterval(current.timer);
    window.clearInterval(current.meter);
    const durationMs = Math.min(VOICE_MAX_MS, Math.round(performance.now() - current.startedAt));
    const stopped = new Promise<void>((resolve) => {
      current.recorder.onstop = () => resolve();
    });
    current.recorder.stop();
    current.recognition?.stop();
    await stopped;
    for (const track of current.stream.getTracks()) track.stop();
    void current.audio?.close();
    if (durationMs < 500 || !sessionToken) {
      setState('idle');
      return;
    }
    setState('uploading');
    try {
      const blob = new Blob(current.chunks, { type: mime ?? 'audio/webm' });
      const transcript = current.transcript.join(' ').trim();
      const { media } = await uploadVoiceNote(
        incidentId,
        blob,
        {
          durationMs,
          capturedAt: Date.now() - durationMs,
          ...(current.levels.length ? { waveform: toWaveform(current.levels) } : {}),
          ...(transcript ? { transcript: transcript.slice(0, 1_000) } : {}),
        },
        sessionToken,
      );
      await onRecorded(media);
      setState('idle');
    } catch {
      setState('error');
    }
  }

  if (!mime) return null;
  return (
    <button
      type="button"
      className={`voice-record-button ${state}`}
      aria-label={state === 'recording' ? `Recording ${formatDuration(elapsed)}, release to send` : 'Hold to record a voice note'}
      data-voice-mime={mime}
      data-voice-state={state}
      onPointerDown={(event) => {
        event.preventDefault();
        (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
        void start();
      }}
      onPointerUp={() => void stop()}
      onPointerCancel={() => void stop()}
      onContextMenu={(event) => event.preventDefault()}
    >
      <Icon name="mic" size={18} />
      {state === 'recording' && <span>{formatDuration(elapsed)}</span>}
      {state === 'uploading' && <span>Sending…</span>}
      {state === 'error' && <span>Mic unavailable</span>}
    </button>
  );
}

/** A received voice note: waveform, duration, play, and the transcript if any. */
export function VoiceNotePlayer({
  media,
  incidentId,
  sessionToken,
  autoPlay = false,
}: {
  media: MediaRef;
  incidentId: string;
  sessionToken: string | null;
  autoPlay?: boolean;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const autoPlayed = useRef(false);
  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    void getMediaUrl(incidentId, media.id, 'original', sessionToken).then(
      (result) => {
        if (!cancelled) setUrl(result.url);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [incidentId, media.id, sessionToken]);
  useEffect(() => {
    if (autoPlay && url && audioRef.current && !autoPlayed.current) {
      autoPlayed.current = true;
      void audioRef.current.play().catch(() => undefined);
    }
  }, [autoPlay, url]);
  const bars = media.waveform?.length ? media.waveform : Array.from({ length: 24 }, () => 0.3);
  return (
    <div className="voice-note" data-voice-note={media.id} data-voice-duration-ms={media.durationMs ?? 0}>
      <button
        type="button"
        className="voice-play"
        aria-label={`Play voice note, ${formatDuration(media.durationMs ?? 0)}`}
        disabled={!url}
        onClick={() => void audioRef.current?.play().catch(() => undefined)}
      >
        <Icon name="play" size={16} />
      </button>
      <span className="voice-waveform" aria-hidden="true">
        {bars.map((value, index) => (
          <i key={index} style={{ height: `${Math.max(12, value * 100)}%` }} />
        ))}
      </span>
      <span className="voice-duration">{formatDuration(media.durationMs ?? 0)}</span>
      {url && <audio ref={audioRef} src={url} preload="metadata" />}
      <small className="voice-transcript" data-voice-transcript={media.transcript ? 'yes' : 'no'}>
        {media.transcript ? `“${media.transcript}”` : 'No transcript'}
      </small>
    </div>
  );
}
