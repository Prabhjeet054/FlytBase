import type { DroneRequestKind, DroneRequestTarget, DroneRequestUrgency } from '@lir/shared';

/** A request to the drone team, from any card, menu or feed item. */
export interface DroneAsk {
  kind: DroneRequestKind;
  target: DroneRequestTarget;
  note?: string;
  urgency?: DroneRequestUrgency;
  targetLabel?: string;
  sourceMediaId?: string;
}

const askListeners = new Set<(ask: DroneAsk) => void>();
const openListeners = new Set<(droneId: string) => void>();

/** Ask the drone team (the workspace sends it and confirms with a toast). */
export function askDrone(ask: DroneAsk): void {
  for (const listener of askListeners) listener(ask);
}

export function onAskDrone(listener: (ask: DroneAsk) => void): () => void {
  askListeners.add(listener);
  return () => askListeners.delete(listener);
}

/** Open a drone's live view (Drones tab, detail open). */
export function openDroneView(droneId: string): void {
  for (const listener of openListeners) listener(droneId);
}

export function onOpenDroneView(listener: (droneId: string) => void): () => void {
  openListeners.add(listener);
  return () => openListeners.delete(listener);
}
