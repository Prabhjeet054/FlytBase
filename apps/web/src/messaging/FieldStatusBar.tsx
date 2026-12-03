import { FIELD_STATUSES } from '@lir/shared';
import { useEffect, useRef, useState } from 'react';

export const MAYDAY_HOLD_MS = 2_000;

export type FieldStatus = (typeof FIELD_STATUSES)[number];

/**
 * One-thumb status buttons for a field phone, and MAYDAY, which must be held
 * for two seconds so a pocket or a glove cannot send it by accident.
 */
export function FieldStatusBar({
  onStatus,
  onMayday,
}: {
  onStatus: (status: FieldStatus) => void;
  onMayday: () => void;
}) {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const hold = useRef<{ startedAt: number; timer: number; tick: number } | null>(null);

  function release() {
    const current = hold.current;
    if (!current) return;
    window.clearTimeout(current.timer);
    window.clearInterval(current.tick);
    hold.current = null;
    setHolding(false);
    setProgress(0);
  }

  useEffect(() => release, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <div className="field-status" role="group" aria-label="Quick status" data-field-status>
      {FIELD_STATUSES.map((status) => (
        <button
          key={status}
          type="button"
          className={`field-status-button ${status === 'Need help' ? 'help' : ''}`}
          onClick={() => {
            onStatus(status);
            setNotice(`Sent "${status}" to command`);
            navigator.vibrate?.(40);
          }}
        >
          {status}
        </button>
      ))}
      <button
        type="button"
        className={`mayday-button ${holding ? 'holding' : ''}`}
        aria-label="MAYDAY — hold for 2 seconds"
        data-mayday-progress={Math.round(progress * 100)}
        style={{ ['--mayday-progress' as string]: `${progress * 100}%` }}
        onPointerDown={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
          release();
          const startedAt = performance.now();
          const tick = window.setInterval(
            () => setProgress(Math.min(1, (performance.now() - startedAt) / MAYDAY_HOLD_MS)),
            50,
          );
          const timer = window.setTimeout(() => {
            release();
            navigator.vibrate?.([200, 100, 200]);
            setNotice('MAYDAY sent to command and everyone within 200 m');
            onMayday();
          }, MAYDAY_HOLD_MS);
          hold.current = { startedAt, timer, tick };
          setHolding(true);
        }}
        onPointerUp={release}
        onPointerCancel={release}
        onPointerLeave={release}
        onContextMenu={(event) => event.preventDefault()}
      >
        MAYDAY
      </button>
      {notice && (
        <p className="field-status-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
