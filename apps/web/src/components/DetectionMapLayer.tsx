import { useState } from 'react';
import type { AnnotationState, DroneState, LatLng } from '@lir/shared';
import type { SiteFeature } from '../api';
import { detectionLabel, directionsFromGate, gatePoint, lookingAtPlace } from './liveViewModel';
import { useGroundPick } from './liveViewSelection';
import { project } from './mapProject';

export function DetectionMapLayer({
  drones,
  annotations,
  features,
  bounds,
  gateFallback,
  onSendToParamedics,
}: {
  drones: Record<string, DroneState>;
  annotations: Record<string, AnnotationState>;
  features: SiteFeature[];
  bounds: [number, number, number, number];
  gateFallback?: LatLng | null;
  onSendToParamedics?: (input: { body: string; lat: number; lng: number; droneId: string }) => void;
}) {
  const pick = useGroundPick();
  const [selected, setSelected] = useState<string | null>(null);
  const [directions, setDirections] = useState<string | null>(null);
  const gate = gatePoint(features, gateFallback);
  const pins = Object.values(drones).flatMap((drone) =>
    drone.warnings
      .filter((warning) => warning.name === 'detection' && warning.detection)
      .slice(-8)
      .map((warning) => {
        const detection = warning.detection!;
        const place = lookingAtPlace(features, detection.lat, detection.lng);
        return {
          id: `${drone.id}:${warning.seq}`,
          droneId: drone.id,
          lat: detection.lat,
          lng: detection.lng,
          label: detectionLabel({ ...detection, ...(place ? { place } : {}) }),
        };
      }),
  );
  const active = pins.find((pin) => pin.id === selected);

  return (
    <>
      {pins.map((pin) => {
        const [x, y] = project(pin.lng, pin.lat, bounds);
        return (
          <button
            key={pin.id}
            type="button"
            className="detection-map-pin"
            data-detection-pin={pin.id}
            aria-label={pin.label}
            style={{ left: `${(x / 540) * 100}%`, top: `${(y / 440) * 100}%` }}
            onClick={(event) => {
              event.stopPropagation();
              setSelected(pin.id);
              setDirections(null);
            }}
          />
        );
      })}
      {pick && <GroundMark pick={pick} bounds={bounds} />}
      {active && (
        <div className="map-seen-popup detection-popup" role="group" aria-label={active.label}>
          <p>{active.label}</p>
          <button
            type="button"
            onClick={() =>
              onSendToParamedics?.({
                body: active.label,
                lat: active.lat,
                lng: active.lng,
                droneId: active.droneId,
              })
            }
          >
            Send to Paramedics
          </button>
          <button
            type="button"
            onClick={() => {
              if (!gate) return;
              setDirections(directionsFromGate(active, gate, Object.values(annotations)));
            }}
          >
            Directions from gate
          </button>
          {directions && <p className="live-directions">{directions}</p>}
        </div>
      )}
    </>
  );
}

function GroundMark({
  pick,
  bounds,
}: {
  pick: { lat: number; lng: number; label: string };
  bounds: [number, number, number, number];
}) {
  const [x, y] = project(pick.lng, pick.lat, bounds);
  return (
    <span
      className="ground-pick-marker"
      data-ground-pick="true"
      style={{ left: `${(x / 540) * 100}%`, top: `${(y / 440) * 100}%` }}
      aria-label={pick.label}
      data-lat={pick.lat}
      data-lng={pick.lng}
    />
  );
}
