import { createHmac, timingSafeEqual } from 'node:crypto';

export const OPS_SESSION_COOKIE = 'ops_session';
export const OPS_SESSION_TTL_SECONDS = 12 * 60 * 60;

interface OperatorSession {
  sub: 'operator';
  displayName: string;
  exp: number;
}

export function signOperatorSession(secret: string, displayName: string, now = Date.now()): string {
  const session: OperatorSession = {
    sub: 'operator',
    displayName,
    exp: Math.floor(now / 1000) + OPS_SESSION_TTL_SECONDS,
  };
  const payload = Buffer.from(JSON.stringify(session)).toString('base64url');
  return `${payload}.${signature(secret, payload)}`;
}

export function verifyOperatorSession(
  secret: string,
  token: string | undefined,
  now = Date.now(),
): OperatorSession | null {
  if (!token) return null;
  const separator = token.lastIndexOf('.');
  if (separator <= 0) return null;

  const payload = token.slice(0, separator);
  const suppliedSignature = token.slice(separator + 1);
  const expectedSignature = signature(secret, payload);
  const supplied = Buffer.from(suppliedSignature, 'base64url');
  const expected = Buffer.from(expectedSignature, 'base64url');
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;

  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('sub' in parsed) ||
      parsed.sub !== 'operator' ||
      !('displayName' in parsed) ||
      typeof parsed.displayName !== 'string' ||
      !('exp' in parsed) ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= Math.floor(now / 1000)
    ) {
      return null;
    }
    return {
      sub: 'operator',
      displayName: parsed.displayName,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

function signature(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}
