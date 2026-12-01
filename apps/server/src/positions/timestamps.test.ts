import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { EventStore } from '../events/eventStore.js';
import { recordPosition } from './recordPosition.js';
import {
  MAX_SOURCE_CLOCK_SKEW_MS,
  normalizeSampleTimestamps,
  normalizeTelemetrySample,
} from './timestamps.js';

describe('server sample timestamp normalization', () => {
  it('keeps capturedAt within 60s in the past and sets receivedAt to server time', () => {
    const warn = vi.fn();
    const serverTime = 1_700_000_000_000;
    const capturedAt = serverTime - 12_000;

    const result = normalizeSampleTimestamps(capturedAt, serverTime, { warn });

    expect(result).toEqual({
      capturedAt,
      receivedAt: serverTime,
      clockCorrected: false,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('replaces capturedAt with receivedAt and warns when skew exceeds 60s in the past', () => {
    const warn = vi.fn();
    const serverTime = 1_700_000_000_000;
    const staleCapturedAt = serverTime - (MAX_SOURCE_CLOCK_SKEW_MS + 1);

    const result = normalizeSampleTimestamps(
      staleCapturedAt,
      serverTime,
      { warn },
      { kind: 'position' },
    );

    expect(result).toEqual({
      capturedAt: serverTime,
      receivedAt: serverTime,
      clockCorrected: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('never trusts a capturedAt in the future (even < 60s ahead)', () => {
    const warn = vi.fn();
    const serverTime = 1_700_000_000_000;
    const futureCapturedAt = serverTime + 2_500;

    const result = normalizeSampleTimestamps(
      futureCapturedAt,
      serverTime,
      { warn },
      { kind: 'position' },
    );

    expect(result).toEqual({
      capturedAt: serverTime,
      receivedAt: serverTime,
      clockCorrected: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('normalizes telemetry sample capturedAt and receivedAt', () => {
    const warn = vi.fn();
    const serverTime = 1_700_000_000_000;
    const normalized = normalizeTelemetrySample(
      {
        droneId: '33333333-3333-4333-8333-333333333333',
        capturedAt: serverTime + 120_000,
        receivedAt: 0,
        fields: { battery: { value: 55 } },
      },
      serverTime,
      { warn },
    );

    expect(normalized.capturedAt).toBe(serverTime);
    expect(normalized.receivedAt).toBe(serverTime);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('clamps position capturedAt 2 minutes in the future to receivedAt', async () => {
    const serverTime = 1_700_000_000_000;
    const twoMinutesFuture = serverTime + 2 * 60_000;
    const warn = vi.fn();

    const normalized = normalizeSampleTimestamps(twoMinutesFuture, serverTime, { warn });
    expect(normalized).toEqual({
      capturedAt: serverTime,
      receivedAt: serverTime,
      clockCorrected: true,
    });
    expect(warn).toHaveBeenCalledTimes(1);

    const createdSamples: Array<{ capturedAt: bigint; receivedAt: bigint }> = [];
    const appendedPayloads: unknown[] = [];
    const prisma = {
      incident: { findUnique: async () => ({ id: 'inc-1', status: 'active' }) },
      positionSample: {
        create: async ({ data }: { data: { capturedAt: bigint; receivedAt: bigint } }) => {
          createdSamples.push(data);
          return { id: 'sample-1' };
        },
        delete: async () => undefined,
      },
      event: { findFirst: async () => null },
    } as unknown as PrismaClient;
    const eventStore = {
      append: async (
        _id: string,
        _type: string,
        _actor: unknown,
        _occurredAt: number,
        payload: unknown,
      ) => {
        appendedPayloads.push(payload);
        return { seq: 1, type: 'position.sampled', payload };
      },
    } as unknown as EventStore;

    await recordPosition(prisma, eventStore, {
      incidentId: '11111111-1111-4111-8111-111111111111',
      subjectKind: 'participant',
      subjectId: '22222222-2222-4222-8222-222222222222',
      lat: 12.97,
      lng: 77.59,
      capturedAt: twoMinutesFuture,
      receivedAt: serverTime,
      actor: { kind: 'participant', id: '22222222-2222-4222-8222-222222222222' },
      occurredAt: serverTime,
      logger: { warn },
    });

    expect(createdSamples[0]?.capturedAt).toBe(BigInt(serverTime));
    expect(createdSamples[0]?.receivedAt).toBe(BigInt(serverTime));
    expect(appendedPayloads[0]).toMatchObject({
      capturedAt: serverTime,
      receivedAt: serverTime,
    });
  });
});
