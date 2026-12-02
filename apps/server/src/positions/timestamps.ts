export const MAX_SOURCE_CLOCK_SKEW_MS = 60_000;

export interface SampleTimestampLogger {
  warn(context: Record<string, unknown>, message: string): void;
}

export function normalizeSampleTimestamps(
  capturedAt: number | undefined,
  serverTime: number,
  logger?: SampleTimestampLogger,
  context?: Record<string, unknown>,
  options?: { maxPastMs?: number },
): { capturedAt: number; receivedAt: number; clockCorrected: boolean } {
  const maxPastMs = options?.maxPastMs ?? MAX_SOURCE_CLOCK_SKEW_MS;
  const receivedAt = serverTime;
  if (capturedAt === undefined) {
    return { capturedAt: receivedAt, receivedAt, clockCorrected: false };
  }
  if (capturedAt > receivedAt) {
    logger?.warn(
      { ...context, capturedAt, receivedAt, skewMs: capturedAt - receivedAt },
      'Source capturedAt is in the future; using server receivedAt',
    );
    return { capturedAt: receivedAt, receivedAt, clockCorrected: true };
  }
  if (receivedAt - capturedAt > maxPastMs) {
    logger?.warn(
      { ...context, capturedAt, receivedAt, skewMs: capturedAt - receivedAt },
      'Source clock skew exceeds 60s; using server receivedAt',
    );
    return { capturedAt: receivedAt, receivedAt, clockCorrected: true };
  }
  return { capturedAt, receivedAt, clockCorrected: false };
}

export function normalizeTelemetrySample<
  T extends { droneId: string; capturedAt?: number; receivedAt?: number; fields: unknown },
>(
  sample: T,
  serverTime: number,
  logger?: SampleTimestampLogger,
): Omit<T, 'capturedAt' | 'receivedAt'> & { capturedAt: number; receivedAt: number } {
  const { capturedAt, receivedAt } = normalizeSampleTimestamps(
    sample.capturedAt,
    serverTime,
    logger,
    { kind: 'telemetry', droneId: sample.droneId },
  );
  return {
    ...sample,
    capturedAt,
    receivedAt,
  };
}
