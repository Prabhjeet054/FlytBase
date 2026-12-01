import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { recordPosition } from '../positions/recordPosition.js';
import { EventRejected } from './errors.js';
import { EventStore } from './eventStore.js';
import { OPERATOR_ACTOR_ID } from './policy.js';

const LOCAL_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/live_incident';

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const envFile = readFileSync(new URL('../../../../.env', import.meta.url), 'utf8');
    const line = envFile.split('\n').find((entry) => entry.startsWith('DATABASE_URL='));
    const value = line?.slice('DATABASE_URL='.length).trim();
    if (value) return value;
  } catch {
    // No .env file. Fall through to the compose default.
  }
  return LOCAL_DATABASE_URL;
}

describe('EventStore against Postgres', () => {
  let prisma: PrismaClient | undefined;
  const url = databaseUrl();

  beforeAll(async () => {
    const client = new PrismaClient({ datasources: { db: { url } } });
    try {
      await client.$queryRaw`SELECT 1`;
      prisma = client;
    } catch {
      await client.$disconnect();
    }
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('appends a hash chain, blocks edits, and thins positions', async (ctx) => {
    if (!prisma) ctx.skip();
    const db = prisma as PrismaClient;
    const store = new EventStore(db);
    const seen: string[] = [];
    store.emitter.on('appended', (event) => seen.push(event.type));

    const now = Date.now();
    const incidentId = randomUUID();
    const ownerId = randomUUID();
    const operatorId = randomUUID();
    const subjectId = randomUUID();
    await db.incident.create({
      data: {
        id: incidentId,
        title: 'Chain',
        type: 'fire',
        status: 'active',
        createdAt: BigInt(now),
        ownerParticipantId: ownerId,
        lat: 52.2,
        lng: 0.12,
      },
    });
    await db.participant.create({
      data: {
        id: operatorId,
        incidentId,
        displayName: 'Operator',
        organization: 'FlytBase',
        role: 'operator',
        joinedAt: BigInt(now),
        deviceKind: 'desktop',
        lastSeenAt: BigInt(now),
      },
    });

    const first = await store.append(
      incidentId,
      'invite.revoked',
      { kind: 'system', id: 'system' },
      now,
      { inviteId: randomUUID() },
    );
    const second = await store.append(
      incidentId,
      'invite.revoked',
      { kind: 'system', id: 'system' },
      now,
      { inviteId: randomUUID() },
    );
    expect(first.seq).toBe(1);
    expect(first.prevHash).toBe('');
    expect(second.seq).toBe(2);
    expect(second.prevHash).toBe(first.hash);
    expect(await store.verifyChain(incidentId)).toEqual({ ok: true });
    expect(seen).toEqual(['invite.revoked', 'invite.revoked']);

    await expect(
      store.append(incidentId, 'handover.note', { kind: 'system', id: 'system' }, now, {
        note: '',
        createdBy: ownerId,
        createdAt: now,
      }),
    ).rejects.toBeInstanceOf(ZodError);

    const close = { lat: 52.2, lng: 0.12, capturedAt: now, receivedAt: now };
    const firstPosition = await recordPosition(db, store, {
      incidentId,
      subjectKind: 'participant',
      subjectId,
      ...close,
      actor: { kind: 'participant', id: subjectId },
      occurredAt: now,
    });
    const held = await recordPosition(db, store, {
      incidentId,
      subjectKind: 'participant',
      subjectId,
      ...close,
      receivedAt: now + 1_000,
      actor: { kind: 'participant', id: subjectId },
      occurredAt: now + 1_000,
    });
    const moved = await recordPosition(db, store, {
      incidentId,
      subjectKind: 'participant',
      subjectId,
      lat: 52.21,
      lng: 0.12,
      capturedAt: now + 2_000,
      receivedAt: now + 2_000,
      actor: { kind: 'participant', id: subjectId },
      occurredAt: now + 2_000,
    });
    expect(firstPosition.event?.type).toBe('position.sampled');
    expect(held.event).toBeNull();
    expect(moved.event?.type).toBe('position.sampled');
    expect(await db.positionSample.count({ where: { incidentId } })).toBe(3);

    const page = await store.list(incidentId, {
      afterSeq: first.seq,
      limit: 10,
      types: ['invite.revoked'],
    });
    expect(page.map((event) => event.seq)).toEqual([2]);

    await store.append(incidentId, 'incident.ended', { kind: 'system', id: 'system' }, now, {
      endedAt: now,
    });
    await expect(
      store.append(incidentId, 'invite.revoked', { kind: 'system', id: 'system' }, now, {
        inviteId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'ended' });
    const bookmark = await store.append(
      incidentId,
      'bookmark.added',
      { kind: 'participant', id: operatorId },
      now,
      { bookmarkId: randomUUID(), timelineAt: now, createdBy: operatorId },
    );
    expect(bookmark.type).toBe('bookmark.added');
    await expect(
      store.append(incidentId, 'bookmark.added', { kind: 'participant', id: subjectId }, now, {
        bookmarkId: randomUUID(),
        timelineAt: now,
        createdBy: subjectId,
      }),
    ).rejects.toMatchObject({ code: 'ended' });
    const consoleBookmark = await store.append(
      incidentId,
      'bookmark.added',
      { kind: 'system', id: OPERATOR_ACTOR_ID },
      now,
      { bookmarkId: randomUUID(), timelineAt: now, createdBy: ownerId },
    );
    expect(consoleBookmark.seq).toBeGreaterThan(bookmark.seq);
    expect(await store.verifyChain(incidentId)).toEqual({ ok: true });

    await expect(
      db.event.update({
        where: { incidentId_seq: { incidentId, seq: 1 } },
        data: { hash: 'edited' },
      }),
    ).rejects.toThrow(/append-only/);
    await expect(
      db.event.delete({ where: { incidentId_seq: { incidentId, seq: 1 } } }),
    ).rejects.toThrow(/append-only/);
  });
});
