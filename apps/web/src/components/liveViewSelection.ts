import { useSyncExternalStore } from 'react';
import type { LatLng } from '@lir/shared';

export interface GroundPick extends LatLng {
  droneId: string;
  label: string;
}

let pick: GroundPick | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function setGroundPick(next: GroundPick | null): void {
  pick = next;
  emit();
}

export function getGroundPick(): GroundPick | null {
  return pick;
}

export function useGroundPick(): GroundPick | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getGroundPick,
    getGroundPick,
  );
}
