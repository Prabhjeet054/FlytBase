import {
  SECTOR_STATUSES,
  SECTOR_STATUS_LABELS,
  sectorAt,
  type AnnotationState,
  type SectorStatus,
} from '@lir/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getIncidentSessionToken, getSectorCoverage, type SectorCoverageRow } from '../api';
import { clockTime } from '../map/peopleModel';
import { teamColor } from './annotationModel';
import { useRealtimeStore } from '../realtime';

const COVERAGE_REFRESH_MS = 10_000;

function hasSectors(annotations: Record<string, AnnotationState>): boolean {
  return Object.values(annotations).some(
    (annotation) => annotation.category === 'search_sector' && annotation.status === 'active',
  );
}

/** Coverage for every active sector, refreshed every 10 s while sectors exist. */
export function useSectorCoverage(incidentId: string | undefined, sessionToken?: string | null) {
  const annotations = useRealtimeStore((state) => state.incidentState.annotations);
  const token = sessionToken ?? (incidentId ? getIncidentSessionToken(incidentId) : null);
  const enabled = Boolean(incidentId && token && hasSectors(annotations));
  const query = useQuery({
    queryKey: ['sector-coverage', incidentId],
    queryFn: () => getSectorCoverage(incidentId!, token!),
    enabled,
    refetchInterval: enabled ? COVERAGE_REFRESH_MS : false,
    staleTime: 5_000,
  });
  return enabled ? (query.data?.sectors ?? []) : [];
}

/** The coordinator's sector board: least covered first. */
export function SectorBoard({
  rows,
  onSelect,
  onClose,
}: {
  rows: readonly SectorCoverageRow[];
  onSelect: (annotationId: string) => void;
  onClose: () => void;
}) {
  return (
    <section className="sector-board map-card" aria-label="Sector board" data-sector-board>
      <header className="annotation-composer-head">
        <h3>Sectors</h3>
        <button type="button" className="text-button" onClick={onClose}>
          Close
        </button>
      </header>
      <table>
        <thead>
          <tr>
            <th>Sector</th>
            <th>Team</th>
            <th>Status</th>
            <th>Covered</th>
            <th>Updated</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.annotationId}
              data-sector-row={row.callsign}
              data-unvisited={row.coverage === 0 ? 'true' : 'false'}
              onClick={() => onSelect(row.annotationId)}
            >
              <td>
                <button type="button" className="text-button">
                  {row.callsign}
                </button>
              </td>
              <td>
                <i
                  className="team-dot"
                  style={{ background: row.team ? teamColor(row.team) : '#3b82f6' }}
                />
                {row.team ?? 'Unassigned'}
              </td>
              <td>{SECTOR_STATUS_LABELS[row.status]}</td>
              <td data-coverage>{row.coverage}%</td>
              <td>{clockTime(row.lastUpdate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/** Assign a team and set status: command saves these as a new sector version. */
export function SectorAssignForm({
  sector,
  teams,
  onSave,
}: {
  sector: AnnotationState;
  teams: readonly string[];
  onSave: (input: { team: string | null; status: SectorStatus }) => Promise<void>;
}) {
  const [team, setTeam] = useState(sector.assignedTeam ?? '');
  const [status, setStatus] = useState<SectorStatus>(
    sector.sectorStatus ?? (sector.assignedTeam ? 'assigned' : 'unassigned'),
  );
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="sector-assign"
      aria-label="Assign sector"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        void onSave({ team: team || null, status }).finally(() => setBusy(false));
      }}
    >
      <label className="annotation-field">
        <span>Team</span>
        <select
          value={team}
          onChange={(event) => {
            setTeam(event.target.value);
            if (event.target.value && status === 'unassigned') setStatus('assigned');
          }}
        >
          <option value="">Unassigned</option>
          {teams.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </label>
      <label className="annotation-field">
        <span>Status</span>
        <select value={status} onChange={(event) => setStatus(event.target.value as SectorStatus)}>
          {SECTOR_STATUSES.map((item) => (
            <option key={item} value={item}>
              {SECTOR_STATUS_LABELS[item]}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button button-primary" disabled={busy}>
        Save sector
      </button>
    </form>
  );
}

/**
 * "Your sector S-4 — 32% covered" for team members, and a nudge when they
 * walk into another team's sector.
 */
export function SectorChip({
  incidentId,
  selfParticipantId,
}: {
  incidentId: string;
  selfParticipantId?: string;
}) {
  const incidentState = useRealtimeStore((state) => state.incidentState);
  const me = selfParticipantId ? incidentState.participants[selfParticipantId] : undefined;
  if (!me?.team) return null;
  const mine = Object.values(incidentState.annotations).filter(
    (annotation) =>
      annotation.category === 'search_sector' &&
      annotation.status === 'active' &&
      annotation.assignedTeam === me.team,
  );
  const own = mine[0];
  const here = me.position ? sectorAt(incidentState.annotations, me.position) : undefined;
  const strayed =
    here && here.assignedTeam && here.assignedTeam !== me.team && mine.length > 0 ? here : undefined;
  if (!own && !strayed) return null;
  return (
    <>
      {own && <OwnSectorChip incidentId={incidentId} sector={own} />}
      {strayed && (
        <span className="sector-nudge" role="alert" data-sector-nudge>
          You are in {strayed.callsign} ({strayed.assignedTeam}&apos;s sector). Your sector is{' '}
          {own?.callsign ?? 'elsewhere'}.
        </span>
      )}
    </>
  );
}

/** Rendered only for someone with a sector, so coverage is fetched only when it is shown. */
function OwnSectorChip({ incidentId, sector }: { incidentId: string; sector: AnnotationState }) {
  const coverage = useSectorCoverage(incidentId);
  const percent = coverage.find((row) => row.annotationId === sector.id)?.coverage;
  return (
    <span className="sector-chip" data-own-sector={sector.callsign}>
      Your sector {sector.callsign ?? sector.label}
      {percent !== undefined ? ` — ${percent}% covered` : ''}
    </span>
  );
}
