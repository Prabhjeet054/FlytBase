import { createHmac, timingSafeEqual } from 'node:crypto';

export const MEDIA_URL_TTL_SECONDS = 10 * 60;
export type MediaVariant = 'original' | 'thumbnail';

export function signMediaUrl(
  secret: string,
  incidentId: string,
  mediaId: string,
  sessionId: string,
  variant: MediaVariant,
  expiresAt: number,
): string {
  return createHmac('sha256', secret)
    .update(`${incidentId}:${mediaId}:${sessionId}:${variant}:${expiresAt}`)
    .digest('base64url');
}

export function verifyMediaUrl(
  secret: string,
  incidentId: string,
  mediaId: string,
  sessionId: string,
  variant: MediaVariant,
  expiresAt: number,
  signature: string,
  now = Date.now(),
): boolean {
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + MEDIA_URL_TTL_SECONDS * 1000
  ) {
    return false;
  }
  const expected = signMediaUrl(secret, incidentId, mediaId, sessionId, variant, expiresAt);
  const expectedBytes = Buffer.from(expected);
  const signatureBytes = Buffer.from(signature);
  return (
    expectedBytes.length === signatureBytes.length && timingSafeEqual(expectedBytes, signatureBytes)
  );
}
