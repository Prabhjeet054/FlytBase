import { FRESHNESS_THRESHOLDS, bearingDeg, haversineMeters } from '@lir/shared';
import { describe, expect, it } from 'vitest';
import {
  ORG_COLORS,
  clusterTeams,
  distanceAndBearing,
  filterPeople,
  findOnMap,
  markerCode,
  orgColor,
  personFeatures,
  personFreshness,
  type MapPerson,
} from './peopleModel';

const now = 1_800_000_000_000;
const thresholds = FRESHNESS_THRESHOLDS.participantPosition;

function person(overrides: Partial<MapPerson> = {}): MapPerson {
  return {
    id: overrides.id ?? 'p1',
    displayName: 'Ravi Kumar',
    organization: 'Fire',
    role: 'field',
    lat: 37.4,
    lng: -121.9,
    source: 'gps',
    capturedAt: now - 1_000,
    receivedAt: now - 900,
    sourceConnected: true,
    ...overrides,
  };
}

describe('organisation colours and codes', () => {
  it('maps organisations to the agreed colours', () => {
    expect(orgColor('Fire')).toBe(ORG_COLORS.fire);
    expect(orgColor('Police')).toBe(ORG_COLORS.police);
    expect(orgColor('Paramedics')).toBe(ORG_COLORS.paramedics);
    expect(orgColor('Utility')).toBe(ORG_COLORS.utility);
    expect(orgColor('Site staff')).toBe(ORG_COLORS.site);
    expect(orgColor('Management')).toBe(ORG_COLORS.other);
    expect(ORG_COLORS.fire).toBe('#ef4444');
    expect(ORG_COLORS.police).toBe('#3b82f6');
  });

  it('uses initials, or a team code when the team has a number', () => {
    expect(markerCode({ displayName: 'Ravi Kumar' })).toBe('RK');
    expect(markerCode({ displayName: 'Meera' })).toBe('ME');
    expect(markerCode({ displayName: 'Ravi Kumar', team: 'Crew 1' })).toBe('C1');
  });
});

describe('personFreshness', () => {
  it('is live, then delayed, then stale with an age tag', () => {
    expect(personFreshness(person(), now, true).state).toBe('live');
    const delayedAt = now - thresholds.liveMs - 1_000;
    expect(personFreshness(person({ capturedAt: delayedAt, receivedAt: delayedAt }), now, true)).toMatchObject({
      state: 'delayed',
      tag: '',
    });
    const staleAt = now - 3 * 60_000;
    expect(personFreshness(person({ capturedAt: staleAt, receivedAt: staleAt }), now, true)).toMatchObject({
      state: 'stale',
      tag: '3 min',
    });
  });

  it('is disconnected with a last-seen tag once the phone has gone', () => {
    const result = personFreshness(
      person({ sourceConnected: false, lastSeenAt: new Date(2026, 0, 1, 2, 41).getTime() }),
      now,
      true,
    );
    expect(result.state).toBe('disconnected');
    expect(result.tag).toBe('last seen 02:41 here');
  });
});

describe('personFeatures', () => {
  it('draws heading arrows only when moving and accuracy circles only above 20 m', () => {
    const drawn = personFeatures(
      [
        person({ id: 'moving', headingDeg: 90, speedMps: 1.5, accuracyM: 35 }),
        person({ id: 'still', headingDeg: 90, speedMps: 0, accuracyM: 8 }),
      ],
      now,
      true,
    );
    const byId = Object.fromEntries(drawn.people.map((feature) => [feature.id, feature.properties]));
    expect(byId.moving?.heading).toBe(90);
    expect(byId.still?.heading).toBe(-1);
    expect(drawn.accuracy.map((feature) => feature.id)).toEqual(['accuracy:moving']);
  });

  it('greys out disconnected people', () => {
    const drawn = personFeatures([person({ sourceConnected: false })], now, true);
    expect(drawn.people[0]?.properties.color).toBe('#64748b');
    expect(drawn.people[0]?.properties.freshness).toBe('disconnected');
  });
});

describe('clusterTeams', () => {
  it('bubbles a team and warns when any member is not live', () => {
    const staleAt = now - 2 * 60_000;
    const grouped = clusterTeams(
      [
        person({ id: 'a', team: 'Crew 1' }),
        person({ id: 'b', team: 'Crew 1', capturedAt: staleAt, receivedAt: staleAt }),
        person({ id: 'c' }),
      ],
      now,
      true,
    );
    expect(grouped.clusters).toEqual([
      expect.objectContaining({ team: 'Crew 1', count: 2, warning: true }),
    ]);
    expect(grouped.loose.map((item) => item.id)).toEqual(['c']);
  });
});

describe('filters and find', () => {
  const people = [
    person({ id: 'f', organization: 'Fire', team: 'Crew 1' }),
    person({ id: 'p', displayName: 'Ana Police', organization: 'Police' }),
    person({ id: 's', organization: 'Police', capturedAt: now - 60_000, receivedAt: now - 60_000 }),
  ];

  it('filters by organisation, team and only-not-live', () => {
    expect(filterPeople(people, { orgs: ['police'], teams: [], onlyNotLive: false }, now, true)).toHaveLength(2);
    expect(filterPeople(people, { orgs: [], teams: ['Crew 1'], onlyNotLive: false }, now, true)).toHaveLength(1);
    expect(
      filterPeople(people, { orgs: [], teams: [], onlyNotLive: true }, now, true).map((item) => item.id),
    ).toEqual(['s']);
  });

  it('finds people, teams and organisations', () => {
    expect(findOnMap(people, 'ana')[0]).toMatchObject({ kind: 'person', participantId: 'p' });
    expect(findOnMap(people, 'crew')[0]).toMatchObject({ kind: 'team', label: 'Crew 1 · 1' });
    expect(findOnMap(people, 'police').some((result) => result.kind === 'org')).toBe(true);
  });
});

describe('distanceAndBearing', () => {
  it('matches haversine distance and bearing', () => {
    const from = { lat: 37.4, lng: -121.9 };
    const to = { lat: 37.401, lng: -121.899 };
    const result = distanceAndBearing(from, to);
    expect(result.distanceM).toBeCloseTo(haversineMeters(from, to), 6);
    expect(result.bearingDeg).toBeCloseTo(bearingDeg(from, to), 6);
    expect(result.compass).toBe('NE');
  });
});
