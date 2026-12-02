import { computeFreshness, formatAge, type FreshnessState } from '@lir/shared';
import { altitudeLabel, type DroneMapPosition } from '../components/droneMapModel';

export function paintDroneMarker(
  root: HTMLElement | null,
  drone: DroneMapPosition,
  now: number,
  viewerConnected: boolean,
  onSelect?: (droneId: string) => void,
): HTMLElement {
  const position = computeFreshness({
    kind: 'dronePosition',
    capturedAt: drone.capturedAt,
    receivedAt: drone.receivedAt,
    now,
    sourceConnected: drone.sourceConnected ?? true,
    viewerConnected,
    exists: true,
  });
  const camera = computeFreshness({
    kind: 'droneTelemetry',
    capturedAt: drone.cameraCapturedAt ?? drone.capturedAt,
    receivedAt: drone.cameraReceivedAt ?? drone.receivedAt,
    now,
    sourceConnected: drone.sourceConnected ?? true,
    viewerConnected,
    exists: Boolean(drone.footprint),
  });
  const el = root ?? buildDroneMarker(drone.id, onSelect);
  const button = el.querySelector('button');
  if (button) {
    button.className = markerClass(position.state, drone);
    button.dataset.freshness = position.state;
    button.setAttribute(
      'aria-label',
      `${drone.name}, ${altitudeLabel(drone.altM)}, heading ${Math.round(drone.headingDeg ?? 0)} degrees`,
    );
  }
  const icon = el.querySelector('.drone-map-icon');
  if (icon instanceof HTMLElement) {
    icon.style.transform = `rotate(${drone.headingDeg ?? 0}deg)`;
    icon.style.color = drone.color ?? '#38bdf8';
  }
  const slash = el.querySelector('.drone-map-slash');
  if (position.state === 'disconnected' && !slash && button) {
    const mark = document.createElement('span');
    mark.className = 'drone-map-slash';
    mark.setAttribute('aria-hidden', 'true');
    button.append(mark);
  } else if (position.state !== 'disconnected') slash?.remove();
  const readout = el.querySelector('.drone-map-readout');
  if (readout) {
    const age =
      position.state === 'stale' || position.state === 'disconnected'
        ? formatAge(position.ageMs ?? 0)
        : '';
    readout.replaceChildren();
    const name = document.createElement('strong');
    name.textContent = drone.name;
    const alt = document.createElement('small');
    alt.textContent = altitudeLabel(drone.altM);
    readout.append(name, alt);
    if (age) {
      const tag = document.createElement('small');
      tag.className = 'marker-age-tag';
      tag.textContent = position.state === 'stale' ? age : `${age} ago`;
      readout.append(tag);
    }
  }
  let footprint = el.querySelector<HTMLElement>('[data-drone-footprint]');
  if (drone.footprint) {
    if (!footprint) {
      footprint = document.createElement('span');
      footprint.hidden = true;
      el.append(footprint);
    }
    footprint.dataset.footprintFreshness = camera.state;
    footprint.dataset.droneFootprint = drone.id;
  } else footprint?.remove();
  return el;
}

export function paintDetectionMarker(
  button: HTMLButtonElement | null,
  label: string,
  onClick: () => void,
): HTMLButtonElement {
  const el = button ?? document.createElement('button');
  el.type = 'button';
  el.className = 'detection-map-pin';
  el.setAttribute('aria-label', label);
  el.onclick = (event) => {
    event.stopPropagation();
    onClick();
  };
  return el;
}

function buildDroneMarker(droneId: string, onSelect?: (droneId: string) => void): HTMLElement {
  const root = document.createElement('div');
  root.className = 'drone-map-pin';
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.droneMarker = droneId;
  button.innerHTML =
    '<span class="drone-map-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 2 L20 21 L12 16 L4 21 Z"></path></svg></span>';
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    onSelect?.(droneId);
  });
  const readout = document.createElement('span');
  readout.className = 'drone-map-readout';
  root.append(button, readout);
  return root;
}

function markerClass(state: FreshnessState, drone: DroneMapPosition): string {
  const hollow = drone.isLastKnown || state === 'disconnected' || state === 'unavailable';
  return [
    'drone-map-hit',
    'freshness-marker',
    `freshness-marker-${state}`,
    hollow ? 'freshness-marker-hollow' : '',
  ]
    .filter(Boolean)
    .join(' ');
}
