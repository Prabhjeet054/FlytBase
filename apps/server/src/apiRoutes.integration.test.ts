import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import type { BuiltApp } from './app.js';
import { signMediaUrl } from './auth/mediaSignature.js';
import type { Config } from './config.js';
import { EventStore } from './events/eventStore.js';

const LOCAL_DATABASE_URL = 'postgresql://postgres:postgres@localhost:5432/live_incident';

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const envFile = readFileSync(new URL('../../../.env', import.meta.url), 'utf8');
    const line = envFile.split('\n').find((entry) => entry.startsWith('DATABASE_URL='));
    const value = line?.slice('DATABASE_URL='.length).trim();
    if (value) return value;
  } catch {
    // No .env file; use the local compose default.
  }
  return LOCAL_DATABASE_URL;
}

const config: Config = {
  DATABASE_URL: databaseUrl(),
  PUBLIC_BASE_URL: 'http://localhost:5173',
  OPERATOR_PASSCODE: 'integration-operator-passcode',
  SIM_API_KEY: 'integration-simulator-key',
  SESSION_SECRET: 'integration-session-secret',
  UPLOAD_DIR: './data/uploads',
  PORT: 3001,
  HOST: '0.0.0.0',
};

describe('operator API against Postgres', () => {
  let prisma: PrismaClient | undefined;
  let built: BuiltApp | undefined;

  beforeAll(async () => {
    const client = new PrismaClient({ datasources: { db: { url: config.DATABASE_URL } } });
    try {
      await client.$queryRaw`SELECT 1`;
    } catch {
      await client.$disconnect();
      return;
    }
    prisma = client;
    built = await buildApp({
      config,
      prisma,
      eventStore: new EventStore(prisma),
    });
  });

  afterAll(async () => {
    await built?.app.close();
    await prisma?.$disconnect();
  });

  it('rejects invalid authentication and persists creation events at sequences 1 and 2', async ({
    skip,
  }) => {
    if (!prisma || !built) skip();

    const { app } = built!;
    const wrongPasscode = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: 'wrong-passcode' },
    });
    expect(wrongPasscode.statusCode).toBe(401);

    const unauthorizedList = await app.inject({ method: 'GET', url: '/api/ops/incidents' });
    expect(unauthorizedList.statusCode).toBe(401);

    const login = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    expect(login.statusCode).toBe(200);
    const setCookie = login.headers['set-cookie'];
    if (typeof setCookie !== 'string') throw new Error('Expected operator session cookie');

    const created = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie: setCookie.split(';', 1)[0] },
      payload: {
        title: `Warehouse fire integration ${randomUUID()}`,
        type: 'fire',
        location: { lat: 37.4, lng: -121.9 },
        siteId: 'chemical-site',
      },
    });
    expect(created.statusCode).toBe(201);
    const { incident } = created.json<{ incident: { id: string } }>();

    const events = await prisma!.event.findMany({
      where: { incidentId: incident.id },
      orderBy: { seq: 'asc' },
    });
    expect(events.map(({ seq, type }) => ({ seq, type }))).toEqual([
      { seq: 1, type: 'incident.created' },
      { seq: 2, type: 'participant.joined' },
    ]);
  });

  it('creates a hashed, incident-scoped invite and enforces join-code lockout', async ({
    skip,
  }) => {
    if (!prisma || !built) skip();
    const { app } = built!;
    const ownerLogin = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    const ownerCookie = ownerLogin.headers['set-cookie'];
    if (typeof ownerCookie !== 'string') throw new Error('Expected operator session cookie');
    const incidentResponse = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie: ownerCookie.split(';', 1)[0] },
      payload: {
        title: `Invite integration ${randomUUID()}`,
        type: 'fire',
        location: { lat: 37.4, lng: -121.9 },
        siteId: 'chemical-site',
      },
    });
    const { incident, ownerSessionToken } = incidentResponse.json<{
      incident: { id: string };
      ownerSessionToken: string;
    }>();

    const inviteResponse = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { label: 'Fire dept', maxUses: 1 },
    });
    expect(inviteResponse.statusCode).toBe(201);
    const createdInvite = inviteResponse.json<{
      invite: { id: string; label: string; uses: number; maxUses: number };
      url: string;
      code: string;
      codeUrl: string;
    }>();
    const token = new URL(createdInvite.url).pathname.split('/').at(-1);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token!, 'base64url')).toHaveLength(32);
    expect(createdInvite.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(createdInvite.code).not.toMatch(/[0O1I]/);
    expect(createdInvite.codeUrl).toBe(`${config.PUBLIC_BASE_URL}/code`);
    expect(createdInvite.invite).toMatchObject({ label: 'Fire dept', uses: 0, maxUses: 1 });

    const storedInvite = await prisma!.invite.findUnique({
      where: { id: createdInvite.invite.id },
    });
    expect(storedInvite?.tokenHash).toBe(createHash('sha256').update(token!).digest('hex'));
    expect(storedInvite?.codeHash).toBe(
      createHmac('sha256', config.SESSION_SECRET).update(createdInvite.code).digest('hex'),
    );
    const storedInviteJson = JSON.stringify(storedInvite, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
    expect(storedInviteJson).not.toContain(token);
    expect(storedInvite?.codeHash).not.toContain(createdInvite.code);

    const listedInvites = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
    });
    expect(listedInvites.json().invites[0]).not.toHaveProperty('tokenHash');
    expect(listedInvites.json().invites[0]).not.toHaveProperty('codeHash');

    const preview = await app.inject({
      method: 'POST',
      url: '/api/join/preview',
      payload: { token },
    });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({
      incident: { id: incident.id, title: expect.stringContaining('Invite integration') },
      inviterOrganization: 'Cockpit',
    });

    const joined = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: {
        code: createdInvite.code,
        displayName: 'Radio Medic',
        organization: 'Paramedics',
        role: 'field',
        team: 'Medic 2',
        deviceKind: 'phone',
      },
    });
    expect(joined.statusCode).toBe(201);
    const joinedBody = joined.json<{
      incident: { id: string; siteId?: string };
      participant: {
        id: string;
        displayName: string;
        organization: string;
        role: string;
        team?: string;
      };
      sessionToken: string;
    }>();
    expect(joined.headers['set-cookie']).toHaveLength(2);
    expect(joined.headers['set-cookie']).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`Path=/i/${incident.id}`),
        expect.stringContaining(`Path=/api/incidents/${incident.id}`),
      ]),
    );
    expect(joinedBody.incident).toMatchObject({ id: incident.id, siteId: 'chemical-site' });
    expect(joinedBody.participant).toMatchObject({
      role: 'field',
      organization: 'Paramedics',
      team: 'Medic 2',
    });
    expect(joinedBody).not.toHaveProperty('incidents');
    expect(joinedBody).not.toHaveProperty('sites');
    expect(joinedBody).not.toHaveProperty('drones');
    expect(joinedBody).not.toHaveProperty('operator');
    const scopedSite = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/sites/chemical-site`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
    });
    expect(scopedSite.statusCode).toBe(200);
    expect(scopedSite.json().id).toBe('chemical-site');

    const otherIncidentResponse = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie: ownerCookie.split(';', 1)[0] },
      payload: {
        title: `Other incident ${randomUUID()}`,
        type: 'fire',
        location: { lat: 37.5, lng: -121.8 },
      },
    });
    expect(otherIncidentResponse.statusCode).toBe(201);
    const otherIncidentId = otherIncidentResponse.json<{ incident: { id: string } }>().incident.id;
    const ownState = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/state`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
    });
    expect(ownState.statusCode).toBe(200);
    const otherState = await app.inject({
      method: 'GET',
      url: `/api/incidents/${otherIncidentId}/state`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
    });
    expect(otherState.statusCode).toBe(403);

    const rejoined = await app.inject({
      method: 'POST',
      url: '/api/join',
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
      payload: {
        code: createdInvite.code,
        displayName: 'Changed name',
        role: 'remote',
      },
    });
    expect(rejoined.statusCode).toBe(200);
    expect(rejoined.json()).toMatchObject({
      rejoined: true,
      participant: { id: joinedBody.participant.id, displayName: 'Radio Medic' },
    });
    const participantCount = await prisma!.participant.count({
      where: { incidentId: incident.id, displayName: 'Radio Medic' },
    });
    expect(participantCount).toBe(1);

    const joinMetric = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/join-metric`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
      payload: { joinMs: 1250 },
    });
    expect(joinMetric.statusCode).toBe(200);

    const manualPosition = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/positions`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
      payload: { lat: 37.41, lng: -121.91, source: 'manual' },
    });
    expect(manualPosition.statusCode).toBe(200);
    const currentState = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/state`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
    });
    expect(currentState.json().participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: joinedBody.participant.id,
          joinMs: 1250,
          position: expect.objectContaining({
            lat: 37.41,
            lng: -121.91,
            source: 'manual',
          }),
        }),
      ]),
    );

    const otherSite = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/sites/park`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
    });
    expect(otherSite.statusCode).toBe(404);
    const publicSiteList = await app.inject({ method: 'GET', url: '/api/sites' });
    expect(publicSiteList.statusCode).toBe(401);

    const deniedInviteList = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${joinedBody.sessionToken}` },
    });
    expect(deniedInviteList.statusCode).toBe(403);

    const exhaustedInvite = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: { token, displayName: 'Second responder', role: 'field' },
    });
    expect(exhaustedInvite.statusCode).toBe(410);

    const revoked = await app.inject({
      method: 'DELETE',
      url: `/api/incidents/${incident.id}/invites/${createdInvite.invite.id}`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
    });
    expect(revoked.statusCode).toBe(200);
    const events = await prisma!.event.findMany({
      where: { incidentId: incident.id },
      orderBy: { seq: 'asc' },
    });
    expect(events.map(({ type }) => type)).toEqual([
      'incident.created',
      'participant.joined',
      'invite.created',
      'participant.joined',
      'participant.updated',
      'position.sampled',
      'invite.revoked',
    ]);

    const revocableInviteResponse = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { label: 'Revocation test' },
    });
    const revocableInvite = revocableInviteResponse.json<{
      invite: { id: string };
      url: string;
    }>();
    const revokedToken = new URL(revocableInvite.url).pathname.split('/').at(-1);
    const revokeInvite = await app.inject({
      method: 'DELETE',
      url: `/api/incidents/${incident.id}/invites/${revocableInvite.invite.id}`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
    });
    expect(revokeInvite.statusCode).toBe(200);
    const revokedJoin = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: { token: revokedToken, displayName: 'Revoked responder', role: 'field' },
    });
    expect(revokedJoin.statusCode).toBe(410);

    const expiringInviteResponse = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { label: 'Expiry test', expiresInMin: 1 },
    });
    const expiringInvite = expiringInviteResponse.json<{
      invite: { id: string };
      url: string;
    }>();
    const expiredToken = new URL(expiringInvite.url).pathname.split('/').at(-1);
    await prisma!.invite.update({
      where: { id: expiringInvite.invite.id },
      data: { expiresAt: BigInt(Date.now() - 1) },
    });
    const expiredJoin = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: { token: expiredToken, displayName: 'Expired responder', role: 'field' },
    });
    expect(expiredJoin.statusCode).toBe(410);

    const rateLimitIp = '192.0.2.45';
    const rateLimitIpHash = createHmac('sha256', config.SESSION_SECRET)
      .update(rateLimitIp)
      .digest('hex');
    await prisma!.joinCodeRateLimit.deleteMany({ where: { ipHash: rateLimitIpHash } });
    try {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const invalidCode = await app.inject({
          method: 'POST',
          url: '/api/join',
          remoteAddress: rateLimitIp,
          payload: { code: 'AAAAAA', displayName: 'Unknown', role: 'field' },
        });
        expect(invalidCode.statusCode).toBe(404);
      }
      const lockedOut = await app.inject({
        method: 'POST',
        url: '/api/join',
        remoteAddress: rateLimitIp,
        payload: { code: 'AAAAAA', displayName: 'Unknown', role: 'field' },
      });
      expect(lockedOut.statusCode).toBe(429);
      expect(lockedOut.headers['retry-after']).toBeTruthy();
    } finally {
      await prisma!.joinCodeRateLimit.deleteMany({ where: { ipHash: rateLimitIpHash } });
    }
  });

  it('ends an incident atomically, revokes all access, and leaves operator review available', async ({
    skip,
  }) => {
    if (!prisma || !built) skip();
    const { app } = built!;
    const operatorLogin = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    const operatorCookie = operatorLogin.headers['set-cookie'];
    if (typeof operatorCookie !== 'string') throw new Error('Expected operator session cookie');
    const cookie = operatorCookie.split(';', 1)[0]!;
    const created = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie },
      payload: {
        title: `End incident integration ${randomUUID()}`,
        type: 'fire',
        location: { lat: 37.4, lng: -121.9 },
      },
    });
    const { incident, ownerSessionToken } = created.json<{
      incident: { id: string };
      ownerSessionToken: string;
    }>();
    const inviteResponse = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { label: 'Field responder' },
    });
    const invite = inviteResponse.json<{ invite: { id: string }; url: string }>();
    const token = new URL(invite.url).pathname.split('/').at(-1)!;
    const joined = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: { token, displayName: 'Field responder', role: 'field' },
    });
    const { sessionToken } = joined.json<{ sessionToken: string }>();

    const unconfirmed = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/end`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { confirmation: 'STOP' },
    });
    expect(unconfirmed.statusCode).toBe(400);

    const ended = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/end`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { confirmation: 'END' },
    });
    expect(ended.statusCode).toBe(200);
    expect(ended.json()).toMatchObject({
      incident: { id: incident.id, status: 'ended', endedAt: expect.any(Number) },
      closedBy: 'Operator',
    });

    const [storedIncident, sessions, storedInvite, events] = await Promise.all([
      prisma!.incident.findUnique({ where: { id: incident.id } }),
      prisma!.session.findMany({ where: { incidentId: incident.id } }),
      prisma!.invite.findUnique({ where: { id: invite.invite.id } }),
      prisma!.event.findMany({ where: { incidentId: incident.id }, orderBy: { seq: 'asc' } }),
    ]);
    expect(storedIncident?.status).toBe('ended');
    expect(storedIncident?.endedAt).not.toBeNull();
    expect(sessions.length).toBe(2);
    expect(sessions.every((session) => session.revokedAt !== null)).toBe(true);
    expect(storedInvite?.revokedAt).not.toBeNull();
    expect(events.at(-1)).toMatchObject({
      type: 'incident.ended',
      payload: { endedAt: Number(storedIncident!.endedAt), closedBy: 'Operator' },
    });

    for (const oldToken of [ownerSessionToken, sessionToken]) {
      const state = await app.inject({
        method: 'GET',
        url: `/api/incidents/${incident.id}/state`,
        headers: { authorization: `Bearer ${oldToken}` },
      });
      expect(state.statusCode).toBe(410);
    }
    const oldInvitePreview = await app.inject({
      method: 'POST',
      url: '/api/join/preview',
      payload: { token },
    });
    expect(oldInvitePreview.statusCode).toBe(410);
    const oldInviteJoin = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: { token, displayName: 'Late responder', role: 'field' },
    });
    expect(oldInviteJoin.statusCode).toBe(410);

    const review = await app.inject({
      method: 'GET',
      url: `/api/ops/incidents/${incident.id}/review`,
      headers: { cookie },
    });
    expect(review.statusCode).toBe(200);
    expect(review.json()).toMatchObject({
      incident: { id: incident.id, status: 'ended' },
      events: expect.arrayContaining([expect.objectContaining({ type: 'incident.ended' })]),
    });
  });

  it('transfers command only after a participant or dedicated invite accepts', async ({ skip }) => {
    if (!prisma || !built) skip();
    const { app } = built!;
    const operatorLogin = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    const operatorCookie = operatorLogin.headers['set-cookie'];
    if (typeof operatorCookie !== 'string') throw new Error('Expected operator session cookie');
    const created = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie: operatorCookie.split(';', 1)[0]! },
      payload: {
        title: `Handover integration ${randomUUID()}`,
        type: 'search',
        location: { lat: 37.4, lng: -121.9 },
      },
    });
    const { incident, ownerSessionToken } = created.json<{
      incident: { id: string; ownerParticipantId: string };
      ownerSessionToken: string;
    }>();
    const firstInviteResponse = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { label: 'Incoming commander' },
    });
    const firstInvite = firstInviteResponse.json<{ url: string }>();
    const firstJoin = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: {
        token: new URL(firstInvite.url).pathname.split('/').at(-1),
        displayName: 'Day commander',
        role: 'remote',
      },
    });
    const first = firstJoin.json<{ participant: { id: string }; sessionToken: string }>();
    const firstOffer = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/handovers`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { targetParticipantId: first.participant.id, note: 'Open issue: check west gate.' },
    });
    expect(firstOffer.statusCode).toBe(201);
    const offer = firstOffer.json<{ handover: { id: string } }>();
    const pending = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/handovers/pending`,
      headers: { authorization: `Bearer ${first.sessionToken}` },
    });
    expect(pending.json()).toMatchObject({
      handover: { id: offer.handover.id, note: 'Open issue: check west gate.' },
    });
    const deniedAcceptance = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/handovers/${offer.handover.id}/accept`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: {},
    });
    expect(deniedAcceptance.statusCode).toBe(403);
    const accepted = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/handovers/${offer.handover.id}/accept`,
      headers: { authorization: `Bearer ${first.sessionToken}` },
      payload: {},
    });
    expect(accepted.statusCode).toBe(200);
    expect(
      await prisma!.incident.findUnique({
        where: { id: incident.id },
        select: { ownerParticipantId: true },
      }),
    ).toEqual({ ownerParticipantId: first.participant.id });
    expect(
      await prisma!.participant.findUnique({
        where: { id: incident.ownerParticipantId },
        select: { role: true },
      }),
    ).toEqual({ role: 'commander' });
    const previousOwnerEnd = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/end`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { confirmation: 'END' },
    });
    expect(previousOwnerEnd.statusCode).toBe(403);

    const commanderInviteResponse = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${first.sessionToken}` },
      payload: { label: 'Day-shift commander', maxUses: 1, defaultRole: 'commander' },
    });
    const commanderInvite = commanderInviteResponse.json<{
      invite: { id: string };
      url: string;
    }>();
    const secondOffer = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/handovers`,
      headers: { authorization: `Bearer ${first.sessionToken}` },
      payload: {
        targetInviteId: commanderInvite.invite.id,
        note: 'Pending request: confirm staffing.',
      },
    });
    expect(secondOffer.statusCode).toBe(201);
    const secondHandover = secondOffer.json<{ handover: { id: string } }>();
    const secondJoin = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: {
        token: new URL(commanderInvite.url).pathname.split('/').at(-1),
        displayName: 'Next commander',
        role: 'remote',
      },
    });
    const second = secondJoin.json<{ participant: { id: string }; sessionToken: string }>();
    const secondPending = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/handovers/pending`,
      headers: { authorization: `Bearer ${second.sessionToken}` },
    });
    expect(secondPending.json()).toMatchObject({
      handover: { id: secondHandover.handover.id, note: 'Pending request: confirm staffing.' },
    });
    const secondAccepted = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/handovers/${secondHandover.handover.id}/accept`,
      headers: { authorization: `Bearer ${second.sessionToken}` },
      payload: {},
    });
    expect(secondAccepted.statusCode).toBe(200);
    const eventTypes = (
      await prisma!.event.findMany({
        where: { incidentId: incident.id },
        orderBy: { seq: 'asc' },
        select: { type: true },
      })
    ).map(({ type }) => type);
    expect(eventTypes.filter((type) => type === 'handover.note')).toHaveLength(2);
    expect(eventTypes.filter((type) => type === 'ownership.transferred')).toHaveLength(2);
    expect(eventTypes.indexOf('handover.note')).toBeLessThan(
      eventTypes.indexOf('ownership.transferred'),
    );
    expect(
      await prisma!.incident.findUnique({
        where: { id: incident.id },
        select: { ownerParticipantId: true },
      }),
    ).toEqual({ ownerParticipantId: second.participant.id });
  });

  it('scopes drones and serves media only through session-bound signed URLs', async ({ skip }) => {
    if (!prisma || !built) skip();
    const { app } = built!;
    const login = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    const operatorCookie = login.headers['set-cookie'];
    if (typeof operatorCookie !== 'string') throw new Error('Expected operator session cookie');

    const createIncident = async (title: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/ops/incidents',
        headers: { cookie: operatorCookie.split(';', 1)[0] },
        payload: { title: `${title} ${randomUUID()}`, type: 'fire', location: { lat: 1, lng: 2 } },
      });
      expect(response.statusCode).toBe(201);
      return response.json<{ incident: { id: string }; ownerSessionToken: string }>();
    };
    const incidentA = await createIncident('Media security A');
    const incidentB = await createIncident('Media security B');

    const droneAId = randomUUID();
    const unattachedDroneId = randomUUID();
    const droneBId = randomUUID();
    for (const [id, name] of [
      [droneAId, 'Attached A'],
      [unattachedDroneId, 'Unattached inventory'],
      [droneBId, 'Attached B'],
    ]) {
      await prisma!.drone.create({
        data: {
          id,
          name,
          model: 'Simulator',
          source: 'simulator',
          capabilities: [],
          status: 'available',
          lastTelemetryAt: BigInt(Date.now()),
        },
      });
    }
    await prisma!.incidentDrone.createMany({
      data: [
        { incidentId: incidentA.incident.id, droneId: droneAId, attachedAt: BigInt(Date.now()) },
        { incidentId: incidentB.incident.id, droneId: droneBId, attachedAt: BigInt(Date.now()) },
      ],
    });
    const drones = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentA.incident.id}/drones`,
      headers: { authorization: `Bearer ${incidentA.ownerSessionToken}` },
    });
    expect(drones.statusCode).toBe(200);
    expect(drones.json().drones.map((drone: { id: string }) => drone.id)).toEqual([droneAId]);
    const incidentState = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentA.incident.id}/state`,
      headers: { authorization: `Bearer ${incidentA.ownerSessionToken}` },
    });
    expect(incidentState.statusCode).toBe(200);
    expect(incidentState.body).not.toContain(unattachedDroneId);
    const crossIncidentDrones = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incidentB.incident.id}/drones`,
      headers: { authorization: `Bearer ${incidentA.ownerSessionToken}` },
    });
    expect(crossIncidentDrones.statusCode).toBe(403);

    const mediaId = randomUUID();
    const mediaPath = `media-security/${mediaId}.png`;
    const absoluteMediaPath = resolve(config.UPLOAD_DIR, mediaPath);
    const mediaBytes = Buffer.from('session-bound-media');
    await mkdir(dirname(absoluteMediaPath), { recursive: true });
    await writeFile(absoluteMediaPath, mediaBytes);
    try {
      await prisma!.media.create({
        data: {
          id: mediaId,
          incidentId: incidentA.incident.id,
          kind: 'photo',
          mime: 'image/png',
          bytes: mediaBytes.length,
          thumbUrl: mediaPath,
          url: mediaPath,
          capturedAt: BigInt(Date.now()),
        },
      });
      const crossIncidentMedia = await app.inject({
        method: 'GET',
        url: `/api/incidents/${incidentA.incident.id}/media/${mediaId}`,
        headers: { authorization: `Bearer ${incidentB.ownerSessionToken}` },
      });
      expect(crossIncidentMedia.statusCode).toBe(403);

      const unauthorizedMedia = await app.inject({
        method: 'GET',
        url: `/api/incidents/${incidentA.incident.id}/media/${mediaId}`,
      });
      expect(unauthorizedMedia.statusCode).toBe(401);

      const incidentASession = await prisma!.session.findFirst({
        where: {
          tokenHash: createHash('sha256').update(incidentA.ownerSessionToken).digest('hex'),
        },
        select: { id: true },
      });
      if (!incidentASession) throw new Error('Expected the incident owner session to exist');
      const expiredAt = Date.now() - 1;
      const expiredSignature = signMediaUrl(
        config.SESSION_SECRET,
        incidentA.incident.id,
        mediaId,
        incidentASession.id,
        'original',
        expiredAt,
      );
      const expiredMedia = await app.inject({
        method: 'GET',
        url: `/api/incidents/${incidentA.incident.id}/media/${mediaId}?session=${incidentASession.id}&variant=original&expires=${expiredAt}&signature=${expiredSignature}`,
      });
      expect(expiredMedia.statusCode).toBe(401);

      const signedUrl = await app.inject({
        method: 'GET',
        url: `/api/incidents/${incidentA.incident.id}/media/${mediaId}/url`,
        headers: { authorization: `Bearer ${incidentA.ownerSessionToken}` },
      });
      expect(signedUrl.statusCode).toBe(200);
      const servedMedia = await app.inject({
        method: 'GET',
        url: signedUrl.json<{ url: string }>().url,
      });
      expect(servedMedia.statusCode).toBe(200);
      expect(servedMedia.body).toBe(mediaBytes.toString());
      expect(servedMedia.headers['referrer-policy']).toBe('no-referrer');

      const ended = await app.inject({
        method: 'POST',
        url: `/api/incidents/${incidentA.incident.id}/end`,
        headers: { authorization: `Bearer ${incidentA.ownerSessionToken}` },
        payload: { confirmation: 'END' },
      });
      expect(ended.statusCode).toBe(200);
      const endedMedia = await app.inject({
        method: 'GET',
        url: signedUrl.json<{ url: string }>().url,
      });
      expect(endedMedia.statusCode).toBe(410);
      const endedIncidentState = await app.inject({
        method: 'GET',
        url: `/api/incidents/${incidentA.incident.id}/state`,
        headers: { authorization: `Bearer ${incidentA.ownerSessionToken}` },
      });
      expect(endedIncidentState.statusCode).toBe(410);
    } finally {
      await unlink(absoluteMediaPath);
    }
  });

  it('creates teams, updates roster roles, and persists participant leave state', async ({
    skip,
  }) => {
    if (!prisma || !built) skip();
    const { app } = built!;
    const operatorLogin = await app.inject({
      method: 'POST',
      url: '/api/ops/login',
      payload: { passcode: config.OPERATOR_PASSCODE },
    });
    const operatorCookie = operatorLogin.headers['set-cookie'];
    if (typeof operatorCookie !== 'string') throw new Error('Expected operator session cookie');
    const createdIncident = await app.inject({
      method: 'POST',
      url: '/api/ops/incidents',
      headers: { cookie: operatorCookie.split(';', 1)[0] },
      payload: {
        title: `People roster ${randomUUID()}`,
        type: 'fire',
        location: { lat: 1, lng: 2 },
      },
    });
    expect(createdIncident.statusCode).toBe(201);
    const { incident, ownerSessionToken } = createdIncident.json<{
      incident: { id: string };
      ownerSessionToken: string;
    }>();
    const inviteResponse = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/invites`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { label: 'Roster test' },
    });
    expect(inviteResponse.statusCode).toBe(201);
    const inviteToken = new URL(inviteResponse.json<{ url: string }>().url).pathname
      .split('/')
      .at(-1);
    if (!inviteToken) throw new Error('Expected invite token');
    const joined = await app.inject({
      method: 'POST',
      url: '/api/join',
      payload: {
        token: inviteToken,
        displayName: 'Roster responder',
        organization: 'Police',
        role: 'field',
      },
    });
    expect(joined.statusCode).toBe(201);
    const { participant, sessionToken } = joined.json<{
      participant: { id: string };
      sessionToken: string;
    }>();

    const createdTeam = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/teams`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { name: 'Crew 1 East' },
    });
    expect(createdTeam.statusCode).toBe(201);
    const assignedTeam = await app.inject({
      method: 'PATCH',
      url: `/api/incidents/${incident.id}/participants/${participant.id}/team`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { team: 'Crew 1 East' },
    });
    expect(assignedTeam.statusCode).toBe(200);
    const assignedRole = await app.inject({
      method: 'PATCH',
      url: `/api/incidents/${incident.id}/participants/${participant.id}/role`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
      payload: { role: 'operator' },
    });
    expect(assignedRole.statusCode).toBe(200);
    const roster = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/state`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
    });
    expect(roster.json()).toMatchObject({
      teams: [{ name: 'Crew 1 East', capacity: 4 }],
      participants: expect.arrayContaining([
        expect.objectContaining({
          id: participant.id,
          role: 'operator',
          team: 'Crew 1 East',
          leftAt: null,
          presenceStatus: 'disconnected',
        }),
      ]),
    });

    const left = await app.inject({
      method: 'POST',
      url: `/api/incidents/${incident.id}/leave`,
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    expect(left.statusCode).toBe(200);
    expect(left.json()).toMatchObject({ left: true });
    const leftRoster = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/state`,
      headers: { authorization: `Bearer ${ownerSessionToken}` },
    });
    expect(leftRoster.json().participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: participant.id,
          leftAt: expect.any(Number),
          presenceStatus: 'disconnected',
        }),
      ]),
    );
    const revokedSession = await app.inject({
      method: 'GET',
      url: `/api/incidents/${incident.id}/state`,
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    expect(revokedSession.statusCode).toBe(401);
  });
});
