import type { FreshnessState } from '@lir/shared';
import { Icon, type IconName } from './Icon';

export type { FreshnessState } from '@lir/shared';

const freshnessCopy: Record<FreshnessState, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  disconnected: 'Disconnected',
  unavailable: 'Unavailable',
};

const freshnessIcons: Record<FreshnessState, IconName> = {
  live: 'activity',
  delayed: 'clock',
  stale: 'alert',
  disconnected: 'wifi',
  unavailable: 'close',
};

export function FreshnessBadge({
  state,
  label: customLabel,
  title,
}: {
  state: FreshnessState;
  label?: string;
  title?: string;
}) {
  const icon = freshnessIcons[state];
  const label = customLabel ?? (state === 'unavailable' ? '— Unavailable' : freshnessCopy[state]);

  return (
    <span
      className={`freshness freshness-${state}`}
      aria-label={`Data freshness: ${freshnessCopy[state]}`}
      title={title}
    >
      <Icon name={icon} size={13} />
      <span>{label}</span>
    </span>
  );
}
