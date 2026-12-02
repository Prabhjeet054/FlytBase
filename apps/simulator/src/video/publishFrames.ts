import { encodeCsiVideoFrame } from '@lir/shared';
import type { SimulatedDrone } from '../droneModel.js';
import { renderVideoFrame } from './renderFrame.js';
import type { StreamControls } from './streamControls.js';

export function nextVideoPackets(
  drones: Iterable<SimulatedDrone>,
  streams: StreamControls,
  frameCounters: Map<string, number>,
  nowMs: number,
): Uint8Array[] {
  const packets: Uint8Array[] = [];
  for (const drone of drones) {
    if (drone.isLinkLost(nowMs)) continue;
    const snapshot = drone.getSnapshot(nowMs);
    for (const stream of drone.profile.streams) {
      if (!streams.allows(drone.droneId, stream.streamId)) continue;
      const counterKey = `${drone.droneId}:${stream.streamId}`;
      const frameNo = (frameCounters.get(counterKey) ?? 0) + 1;
      frameCounters.set(counterKey, frameNo);
      const encode = streams.encodeFor(drone.droneId, stream.streamId);
      const rendered = renderVideoFrame({
        pose: {
          lat: snapshot.position.lat,
          lng: snapshot.position.lng,
          altM: Math.max(snapshot.position.altM, 0.5),
          headingDeg: snapshot.position.headingDeg,
          gimbalPitchDeg: snapshot.camera.gimbalPitchDeg,
          gimbalYawDeg: snapshot.camera.gimbalYawDeg,
          fovHDeg: stream.fovHDeg,
          fovVDeg: stream.fovVDeg,
          zoom: snapshot.camera.zoom,
        },
        kind: stream.kind,
        timeSec: nowMs / 1_000,
        droneName: snapshot.name,
        capturedAtMs: nowMs,
        frameNo,
        width: encode.width,
        height: encode.height,
        jpegQuality: encode.jpegQuality,
      });
      packets.push(
        encodeCsiVideoFrame(
          {
            droneId: drone.droneId,
            streamId: stream.streamId,
            frameNo,
            capturedAt: nowMs,
            width: rendered.width,
            height: rendered.height,
            mime: 'image/jpeg',
          },
          rendered.jpeg,
        ),
      );
    }
  }
  return packets;
}
