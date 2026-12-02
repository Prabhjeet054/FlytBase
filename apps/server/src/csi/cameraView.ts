import type {
  CsiDroneCamera,
  CsiDronePosition,
  CsiStreamDescriptor,
  DroneCameraView,
} from '@lir/shared';

/** Resolve the camera pose stored on a telemetry sample from the CSI message and the registered stream. */
export function cameraViewForTelemetry(
  streams: readonly CsiStreamDescriptor[],
  position: CsiDronePosition,
  camera: CsiDroneCamera | undefined,
): DroneCameraView | undefined {
  if (!camera) return undefined;
  const stream = streams.find((item) => item.streamId === camera.streamId);
  if (!stream) return undefined;
  return {
    altM: position.altM,
    headingDeg: position.headingDeg,
    gimbalPitchDeg: camera.gimbalPitchDeg,
    gimbalYawDeg: camera.gimbalYawDeg,
    fovHDeg: stream.fovHDeg,
    fovVDeg: stream.fovVDeg,
    zoom: camera.zoom,
    streamKind: stream.kind,
  };
}

export function cameraField(
  camera: DroneCameraView | undefined,
): { camera: DroneCameraView } | Record<string, never> {
  return camera ? { camera } : {};
}
