import { describe, expect, it } from 'vitest';
import { snapshotRecords, shareSnapshotBodySchema } from './shareSnapshot.js';

const incidentId = '11111111-1111-4111-8111-111111111111';
const droneId = 'd0000002-0000-4000-8000-000000000002';
const participantId = '22222222-2222-4222-8222-222222222221';

describe('snapshot records', () => {
  it('stores the frame, pose, footprint, and caption on linked events', () => {
    const body = shareSnapshotBodySchema.parse({
      droneId,
      streamKind: 'thermal',
      capturedAt: Date.UTC(2026, 11, 2, 2, 31, 14),
      jpegBase64: 'a'.repeat(32),
      lat: 37.39982,
      lng: -121.90043,
      headingDeg: 20,
      caption: 'Drone 2 thermal, 02:31:14, looking at roof of Building B',
      footprint: [
        { lat: 37.4, lng: -121.901 },
        { lat: 37.4, lng: -121.899 },
        { lat: 37.401, lng: -121.9 },
      ],
      pose: {
        lat: 37.4,
        lng: -121.9,
        altM: 80,
        headingDeg: 20,
        gimbalPitchDeg: -90,
        gimbalYawDeg: 0,
        fovHDeg: 48,
        fovVDeg: 39,
        zoom: 1,
        streamKind: 'thermal',
      },
    });
    const records = snapshotRecords({
      body,
      incidentId,
      participantId,
      mediaId: '33333333-3333-4333-8333-333333333333',
      relativePath: 'incidents/x/snapshots/frame.jpg',
      bytes: 128,
      messageId: '44444444-4444-4444-8444-444444444444',
      now: body.capturedAt,
    });
    expect(records.media.kind).toBe('snapshot');
    expect(records.mediaPayload.caption).toBe(body.caption);
    expect(records.mediaPayload.footprint).toEqual(body.footprint);
    expect(records.mediaPayload.pose).toEqual(body.pose);
    expect(records.messagePayload.body).toBe(body.caption);
    expect(records.messagePayload.attachments).toEqual([records.media]);
  });
});
