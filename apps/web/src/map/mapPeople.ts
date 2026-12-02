import type { ParticipantState } from '@lir/shared';
import type { IncidentStateParticipant } from '../api';
import type { PresenceDeltaItem } from '../realtime';
import type { MapPerson } from './peopleModel';

/**
 * Merge the REST roster with live realtime state into the people the map draws.
 * Remote participants and people who left are not on the map.
 */
export function buildMapPeople(
  roster: readonly IncidentStateParticipant[] | undefined,
  live: Record<string, ParticipantState>,
  presence: Record<string, PresenceDeltaItem>,
): MapPerson[] {
  return (roster ?? []).flatMap((participant) => {
    if (participant.role === 'remote' || participant.leftAt !== null) return [];
    const realtime = live[participant.id];
    if (realtime?.leftAt !== undefined) return [];
    const rtPos = realtime?.position;
    const apiPos = participant.position;
    const useRealtime = rtPos !== undefined && (!apiPos || rtPos.receivedAt >= apiPos.recordedAt);
    if (!useRealtime && !apiPos) return [];
    const meta = presence[participant.id];
    const presenceState = realtime?.presence ?? meta?.presence ?? participant.presenceStatus;
    const battery = realtime?.battery ?? meta?.battery ?? participant.batteryPercent ?? undefined;
    const base = {
      id: participant.id,
      displayName: realtime?.displayName ?? participant.displayName,
      organization: realtime?.organization ?? participant.organization,
      role: realtime?.role ?? participant.role,
      ...((realtime?.team ?? participant.team) ? { team: realtime?.team ?? participant.team } : {}),
      sourceConnected: presenceState === 'connected',
      lastSeenAt: Math.max(realtime?.lastSeenAt ?? 0, participant.lastSeenAt, meta?.lastSeenAt ?? 0),
      ...(battery !== undefined && battery !== null ? { battery } : {}),
      ...(meta?.networkType ? { networkType: meta.networkType } : {}),
    };
    if (useRealtime && rtPos) {
      return [
        {
          ...base,
          lat: rtPos.lat,
          lng: rtPos.lng,
          source: rtPos.source ?? 'gps',
          ...(rtPos.accuracyM !== undefined ? { accuracyM: rtPos.accuracyM } : {}),
          ...(rtPos.headingDeg !== undefined ? { headingDeg: rtPos.headingDeg } : {}),
          ...(rtPos.speedMps !== undefined ? { speedMps: rtPos.speedMps } : {}),
          capturedAt: rtPos.capturedAt,
          receivedAt: rtPos.receivedAt,
        },
      ];
    }
    return [
      {
        ...base,
        lat: apiPos!.lat,
        lng: apiPos!.lng,
        source: apiPos!.source,
        capturedAt: apiPos!.recordedAt,
        receivedAt: apiPos!.recordedAt,
      },
    ];
  });
}
