import type { PrismaClient } from '@prisma/client';
import {
  sectorCoverage,
  sectorStatus,
  sortSectorBoard,
  trackSegments,
  type IncidentState,
  type SectorBoardRow,
  type TrackPoint,
} from '@lir/shared';

export interface SectorCoverageRow extends SectorBoardRow {
  coveredCells: Array<[number, number]>;
}

/**
 * Coverage for every active search sector: ground within 10 m of the tracks of
 * the sector's assigned team. Uses the raw position samples (not the thinned
 * events), so a sector's coverage never drops when a page reloads.
 */
export async function computeSectorCoverage(
  prisma: PrismaClient,
  incidentId: string,
  state: IncidentState,
): Promise<SectorCoverageRow[]> {
  const sectors = Object.values(state.annotations).filter(
    (annotation) =>
      annotation.category === 'search_sector' &&
      annotation.status === 'active' &&
      annotation.geometry.type === 'Polygon',
  );
  if (sectors.length === 0) return [];
  const teams = new Set(sectors.flatMap((sector) => (sector.assignedTeam ? [sector.assignedTeam] : [])));
  const members = await prisma.participant.findMany({
    where: { incidentId, team: { in: [...teams] } },
    select: { id: true, team: true },
  });
  const samples = members.length
    ? await prisma.positionSample.findMany({
        where: {
          incidentId,
          subjectKind: 'participant',
          subjectId: { in: members.map((member) => member.id) },
          source: { not: 'manual' },
        },
        orderBy: { capturedAt: 'asc' },
        select: { subjectId: true, lat: true, lng: true, capturedAt: true },
      })
    : [];
  const tracksByParticipant = new Map<string, TrackPoint[]>();
  for (const sample of samples) {
    const list = tracksByParticipant.get(sample.subjectId) ?? [];
    list.push({ lat: sample.lat, lng: sample.lng, at: Number(sample.capturedAt) });
    tracksByParticipant.set(sample.subjectId, list);
  }

  const rows = sectors.map((sector) => {
    const ring = sector.geometry.type === 'Polygon' ? (sector.geometry.coordinates[0] ?? []) : [];
    const teamTracks = members
      .filter((member) => member.team === sector.assignedTeam)
      .flatMap((member) => trackSegments(tracksByParticipant.get(member.id) ?? []));
    const coverage = sectorCoverage(ring, teamTracks);
    const lastPoint = Math.max(0, ...teamTracks.flatMap((track) => track.map((point) => point.at)));
    return {
      annotationId: sector.id,
      callsign: sector.callsign ?? sector.label,
      label: sector.label,
      team: sector.assignedTeam ?? null,
      status: sectorStatus(sector),
      coverage: coverage.percent,
      lastUpdate: Math.max(sector.createdAt, lastPoint),
      coveredCells: coverage.coveredCells,
    };
  });
  const order = sortSectorBoard(rows).map((row) => row.annotationId);
  return order.map((id) => rows.find((row) => row.annotationId === id)!);
}
