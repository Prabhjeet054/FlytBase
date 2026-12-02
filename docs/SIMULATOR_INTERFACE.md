# Common Simulator Interface (CSI) — `csi/1`

Protocol specification between external or simulated drone fleets and the Live Incident Response server.

> Design principle: **the product displays drone state and routes field requests to the operator console / stand-in simulator; it never issues flight or payload commands to an aircraft.**

## Transport & Authentication

- **Endpoint**: `wss://<server>/csi` (`ws://<host>:<port>/csi` in local development).
- **HTTP upgrade header**:
  - `x-sim-key: <SIM_API_KEY>` (required; validated in constant time against server `SIM_API_KEY`). Connections missing or failing `x-sim-key` are rejected at HTTP upgrade with `401 Unauthorized`.
- **Topology**: **One WebSocket connection per simulator**, multiplexing any number of drones identified by `droneId` (UUID v4).
- **Framing**:
  - **JSON UTF-8 text frames** for control, registration, telemetry, detections, and events.
  - **Binary frames** with a fixed **64-byte big-endian header** followed by JPEG image bytes for live video frames.
- **Validation**: Every incoming JSON and binary frame is validated with the `@lir/shared` Zod schemas (`packages/shared/src/csi.ts`). Invalid payloads receive `server.ack { ok: false, code: 'invalid_payload', error }` and are never written to incident event logs.

---

## Simulator → Server JSON Messages

Every JSON message includes a `type` discriminator and an optional correlation `messageId` (echoed in `server.ack`).

### `sim.hello`

Must be sent after opening the WebSocket connection to identify the simulator instance.

```json
{
  "type": "sim.hello",
  "messageId": "msg-1",
  "simulatorId": "sim-north-01",
  "version": "csi/1",
  "name": "North Valley Drone Sim"
}
```

### `drone.register`

Registers or updates a drone in the server's simulator inventory (making it available for operators to attach to an incident). Unattached drones are **never** exposed to incident participants.

```json
{
  "type": "drone.register",
  "droneId": "33333333-3333-4333-8333-333333333301",
  "name": "UAV 02",
  "model": "Matrice 350 RTK",
  "capabilities": ["video.rgb", "video.thermal", "gimbal", "spotlight"],
  "streams": [
    {
      "streamId": "rgb-main",
      "kind": "rgb",
      "width": 1280,
      "height": 720,
      "fovHDeg": 82,
      "fovVDeg": 52
    },
    {
      "streamId": "thermal-1",
      "kind": "thermal",
      "width": 640,
      "height": 512,
      "fovHDeg": 48,
      "fovVDeg": 39
    }
  ]
}
```

### `drone.telemetry`

High-rate telemetry & position updates for a registered drone.
`fields` is **open-ended** (`Record<string, { value, unit?, label?, severity? }>`). Unknown model-specific fields are preserved verbatim and rendered as-is in the UI.

```json
{
  "type": "drone.telemetry",
  "droneId": "33333333-3333-4333-8333-333333333301",
  "capturedAt": 1796226000000,
  "position": {
    "lat": 37.4219,
    "lng": -121.9102,
    "altM": 64.5,
    "headingDeg": 135
  },
  "camera": {
    "streamId": "rgb-main",
    "gimbalPitchDeg": -35,
    "gimbalYawDeg": 12,
    "zoom": 4
  },
  "fields": {
    "battery": { "value": 78, "unit": "%", "label": "Battery", "severity": "ok" },
    "altitudeM": { "value": 64.5, "unit": "m", "label": "Altitude" },
    "lidarRangeM": { "value": 42.1, "unit": "m", "label": "LiDAR range" }
  }
}
```

Server handling:

- Clamps skewed/future `capturedAt` against server `receivedAt` (`±60s` clock guard).
- Stores the latest full-rate sample in memory immediately.
- For every active incident the drone is currently attached to:
  - Maps to `drone.telemetry.sampled` **thinned to at most 1 event/second per drone** in the event log (plus `position.sampled` thinned via position move/interval policy).
  - If no telemetry is received for **5 seconds**, the server marks each stream `disconnected` (`drone.stream.state`) and appends a `drone.event` with `name: "link_lost"` under the `simulator` actor.

### `drone.event`

Operational or safety event emitted by the aircraft/simulator.

- Standard `kind` values: `'battery_low' | 'rth_started' | 'landed' | 'took_off' | 'link_lost' | 'link_restored' | 'detection' | 'mission_started' | 'mission_done'` (other non-empty `string` values are also accepted).
- `severity`: `'ok' | 'info' | 'warn' | 'warning' | 'critical'`
- `message`: human-readable summary string.
- `data?`: optional structured metadata object.

```json
{
  "type": "drone.event",
  "messageId": "msg-4",
  "droneId": "33333333-3333-4333-8333-333333333301",
  "capturedAt": 1796226002000,
  "kind": "battery_low",
  "severity": "warn",
  "message": "Battery below 20% threshold",
  "data": { "batteryPct": 19 }
}
```

Maps to `drone.event` in attached incidents under actor kind `simulator`. `link_lost` sets every stream to `disconnected`. `stream_stopped` / `stream_started` (with `data.streamId`) set that stream to `stopped` or back to live/delayed.

### `drone.detection`

AI/sensor detection reported from an onboard stream (`label`: `'person' | 'hotspot' | 'vehicle' | string`, `confidence` `[0, 1]`, `lat`, `lng`, optional `bbox`). Maps to `drone.event` (`name: 'detection'`) and an `alert.raised` whose message names the stream and the nearest site feature (point-in-polygon, for example `Thermal: person detected on roof of Building B`).

```json
{
  "type": "drone.detection",
  "messageId": "msg-5",
  "droneId": "33333333-3333-4333-8333-333333333301",
  "capturedAt": 1796226003000,
  "streamId": "thermal-1",
  "label": "hotspot",
  "confidence": 0.93,
  "lat": 37.4224,
  "lng": -121.9098,
  "bbox": { "x": 120, "y": 80, "width": 64, "height": 48 }
}
```

### `drone.unregister`

Cleanly removes a drone from the live simulator connection and transitions attached incidents' stream state to `disconnected`.

```json
{
  "type": "drone.unregister",
  "messageId": "msg-6",
  "droneId": "33333333-3333-4333-8333-333333333301"
}
```

---

## Binary Video Frame Format (64-Byte Header + JPEG Payload)

Video frames MUST be sent as WebSocket **binary** messages structured as:

| Offset | Size (bytes) | Field           | Encoding                                            |
| ------ | ------------ | --------------- | --------------------------------------------------- |
| `0`    | `4`          | Magic / version | ASCII `'CSI1'` (`0x43 0x53 0x49 0x31`)              |
| `4`    | `16`         | `droneId`       | Raw 128-bit UUID bytes (big-endian)                 |
| `20`   | `16`         | `streamId`      | UTF-8 NUL-padded (`1..16` bytes, e.g. `"rgb-main"`) |
| `36`   | `4`          | `frameNo`       | Unsigned 32-bit integer (`uint32be`)                |
| `40`   | `8`          | `capturedAt`    | Unsigned 64-bit integer Unix ms (`uint64be`)        |
| `48`   | `2`          | `width`         | Unsigned 16-bit integer (`uint16be`)                |
| `50`   | `2`          | `height`        | Unsigned 16-bit integer (`uint16be`)                |
| `52`   | `12`         | `mime`          | UTF-8 NUL-padded (`"image/jpeg"`)                   |
| `64`   | `N >= 1`     | Frame payload   | Raw JPEG bytes                                      |

Server handling:

- Validates the 64-byte header and non-empty payload.
- Keeps the latest JPEG per stream in memory. A viewer that emits `drone.video.subscribe` `{ droneId, streamId }` joins `incident:<id>:drone:<droneId>:<streamId>` and immediately receives that frame. Frames are forwarded only to sockets in that room, through the priority scheduler at P5 on `socket.volatile`.
- Each stream moves `live` (frame age ≤ 1.5 s) → `delayed` (≤ 4 s) → `frozen` (telemetry still arriving, no new frame for > 4 s) → `stopped` (simulator `stream_stopped`) → `disconnected` (link lost). Transitions append `drone.stream.state` with `streamId`.

### Review stills, not full video

The server does **not** record a video file. Storage keeps JPEG stills only: one keyframe every 5 s per active stream, plus every frame inside ±10 s of a detection or a `video.still.request`. Files go to `UPLOAD_DIR/incidents/<id>/frames/` and are logged as `media` rows of kind `snapshot`, linked by a `media.shared` event. Full-rate video stays in memory for live viewers and is discarded.

---

## Server → Simulator JSON Messages

### `server.ack`

Sent in response to control/registration/event/telemetry/detection messages (and invalid frames).

```json
{
  "type": "server.ack",
  "ackType": "drone.register",
  "messageId": "msg-2",
  "droneId": "33333333-3333-4333-8333-333333333301",
  "ok": true,
  "serverTime": 1796226000123
}
```

### `server.request.notify`

Sent whenever a responder or operator submits a field `drone_request` (`look_at`, `follow`, `revisit_detection`, `other`), so the stand-in simulator console can display incoming field requests for human review without granting command/control to participants.

```json
{
  "type": "server.request.notify",
  "incidentId": "11111111-1111-4111-8111-111111111111",
  "requestId": "99999999-9999-4999-8999-999999999999",
  "kind": "look_at",
  "target": { "lat": 37.422, "lng": -121.911 },
  "note": "Check smoke near Tank 3",
  "createdAt": 1796226001000
}
```
