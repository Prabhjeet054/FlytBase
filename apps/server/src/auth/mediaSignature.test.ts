import { describe, expect, it } from 'vitest';
import { signMediaUrl, verifyMediaUrl } from './mediaSignature.js';

const secret = 'media-signing-secret';
const incidentId = '8205bd02-634e-41de-bfc4-5a4ec8ea6a40';
const mediaId = '35c8b329-995d-4094-bbda-ddc46d41ac34';
const sessionId = '98d4523e-01b7-40b1-bc50-93f22b0ad068';
const now = 1_800_000_000_000;

describe('signed media URLs', () => {
  it('binds the signature to the incident, media, session, variant, and expiry', () => {
    const expiresAt = now + 60_000;
    const signature = signMediaUrl(secret, incidentId, mediaId, sessionId, 'thumbnail', expiresAt);
    expect(
      verifyMediaUrl(
        secret,
        incidentId,
        mediaId,
        sessionId,
        'thumbnail',
        expiresAt,
        signature,
        now,
      ),
    ).toBe(true);
    expect(
      verifyMediaUrl(secret, incidentId, mediaId, sessionId, 'original', expiresAt, signature, now),
    ).toBe(false);
    expect(
      verifyMediaUrl(
        secret,
        incidentId,
        mediaId,
        '6f800c52-5852-4c65-99a2-1c0861e23a4c',
        'thumbnail',
        expiresAt,
        signature,
        now,
      ),
    ).toBe(false);
  });

  it('rejects expired and overlong expiries', () => {
    const expiredAt = now - 1;
    const expired = signMediaUrl(secret, incidentId, mediaId, sessionId, 'original', expiredAt);
    expect(
      verifyMediaUrl(secret, incidentId, mediaId, sessionId, 'original', expiredAt, expired, now),
    ).toBe(false);

    const overlongAt = now + 10 * 60_000 + 1;
    const overlong = signMediaUrl(secret, incidentId, mediaId, sessionId, 'original', overlongAt);
    expect(
      verifyMediaUrl(secret, incidentId, mediaId, sessionId, 'original', overlongAt, overlong, now),
    ).toBe(false);
  });
});
