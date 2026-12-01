import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  ApiError,
  assignParticipantRole,
  assignParticipantTeam,
  createIncidentTeam,
  leaveIncident,
  removeIncidentParticipant,
  type IncidentStateParticipant,
  type IncidentTeam,
  type LatLng,
  type ParticipantRole,
} from '../api';
import { useUiStore } from '../stores/ui';
import { serverNow, useRealtimeStore } from '../realtime';
import { FreshnessBadge } from './FreshnessBadge';
import { Icon, type IconName } from './Icon';

type RosterFilter = 'all' | 'onscene' | 'remote' | 'left';

const filters: Array<{ value: RosterFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'onscene', label: 'On scene' },
  { value: 'remote', label: 'Remote' },
  { value: 'left', label: 'Left' },
];

const assignableRoles: ParticipantRole[] = ['commander', 'operator', 'field', 'remote', 'observer'];
const avatarColors = ['violet', 'teal', 'orange', 'blue'];

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

function positionAge(recordedAt: number, now: number) {
  const ageSeconds = Math.max(0, Math.floor((now - recordedAt) / 1000));
  if (ageSeconds < 60) return `${ageSeconds}s ago`;
  if (ageSeconds < 3600) return `${Math.floor(ageSeconds / 60)}m ago`;
  return `${Math.floor(ageSeconds / 3600)}h ago`;
}

function distanceMeters(from: LatLng, to: LatLng) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(to.lat - from.lat);
  const longitudeDelta = radians(to.lng - from.lng);
  const arc = Math.min(
    1,
    Math.sin(latitudeDelta / 2) ** 2 +
      Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(longitudeDelta / 2) ** 2,
  );
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(arc), Math.sqrt(1 - arc));
}

function formatDistance(distance: number) {
  return distance < 1000 ? `${Math.round(distance)} m` : `${(distance / 1000).toFixed(1)} km`;
}

function formatLeftTime(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function deviceIcon(deviceKind: IncidentStateParticipant['deviceKind']): IconName {
  if (deviceKind === 'phone') return 'phone';
  if (deviceKind === 'tablet') return 'tablet';
  return 'desktop';
}

function roleLabel(role: string) {
  return role.charAt(0).toUpperCase() + role.slice(1);
}

function groupByOrganizationAndTeam(participants: IncidentStateParticipant[]) {
  const organizations = new Map<string, Map<string, IncidentStateParticipant[]>>();
  for (const participant of participants) {
    const teams = organizations.get(participant.organization) ?? new Map();
    const team = participant.team ?? 'Unassigned';
    teams.set(team, [...(teams.get(team) ?? []), participant]);
    organizations.set(participant.organization, teams);
  }
  return Array.from(organizations, ([organization, teams]) => ({
    organization,
    teams: Array.from(teams, ([team, members]) => ({ team, members })),
  })).sort((left, right) => left.organization.localeCompare(right.organization));
}

interface PeopleRosterProps {
  incidentId: string;
  incidentLocation: LatLng;
  participants?: IncidentStateParticipant[];
  teams?: IncidentTeam[];
  sessionToken: string | null;
}

export function PeopleRoster({
  incidentId,
  incidentLocation,
  participants = [],
  teams = [],
  sessionToken,
}: PeopleRosterProps) {
  const [filter, setFilter] = useState<RosterFilter>('all');
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [teamName, setTeamName] = useState('');
  const clockOffsetMs = useRealtimeStore((state) => state.clockOffsetMs);
  const presenceMeta = useRealtimeStore((state) => state.presenceMeta);
  const [now, setNow] = useState(() => serverNow());
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const addToast = useUiStore((state) => state.addToast);
  useEffect(() => {
    setNow(serverNow());
  }, [clockOffsetMs, participants]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(serverNow()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const self = participants.find((participant) => participant.isSelf);
  const canManage = Boolean(sessionToken && self && ['owner', 'commander'].includes(self.role));
  const activeParticipants = participants.filter((participant) => participant.leftAt === null);
  const leftParticipants = participants.filter((participant) => participant.leftAt !== null);
  const visibleParticipants = useMemo(() => {
    if (filter === 'left') return leftParticipants;
    if (filter === 'onscene') {
      return activeParticipants.filter((participant) => participant.role !== 'remote');
    }
    if (filter === 'remote') {
      return activeParticipants.filter((participant) => participant.role === 'remote');
    }
    return activeParticipants;
  }, [activeParticipants, filter, leftParticipants]);
  const rosterTeams = new Map<string, IncidentTeam>(teams.map((team) => [team.name, team]));
  for (const participant of participants) {
    if (participant.team && !rosterTeams.has(participant.team)) {
      rosterTeams.set(participant.team, { name: participant.team, capacity: 4 });
    }
  }
  const liveCounts = new Map<string, number>();
  const teamCounts = new Map<string, number>();
  for (const participant of activeParticipants) {
    if (!participant.team) continue;
    teamCounts.set(participant.team, (teamCounts.get(participant.team) ?? 0) + 1);
    if (participant.presenceStatus === 'connected') {
      liveCounts.set(participant.team, (liveCounts.get(participant.team) ?? 0) + 1);
    }
  }

  async function runRosterAction(action: () => Promise<unknown>, successMessage: string) {
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ['incident-state', incidentId] });
      addToast(successMessage, 'success');
      return true;
    } catch (error) {
      addToast(
        error instanceof ApiError || error instanceof Error
          ? error.message
          : 'The people list could not be updated.',
        'warning',
      );
      return false;
    }
  }

  function createTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = teamName.trim();
    if (!sessionToken || !name) return;
    void runRosterAction(async () => {
      await createIncidentTeam(incidentId, sessionToken, name);
      setTeamName('');
      setCreatingTeam(false);
    }, `${name} created.`);
  }

  function changeRole(participant: IncidentStateParticipant, value: string) {
    if (!sessionToken) return;
    const role = assignableRoles.find((candidate) => candidate === value);
    if (!role) return;
    void runRosterAction(
      () => assignParticipantRole(incidentId, participant.id, sessionToken, role),
      `${participant.displayName}'s role updated.`,
    );
  }

  function changeTeam(participant: IncidentStateParticipant, value: string) {
    if (!sessionToken) return;
    void runRosterAction(
      () =>
        assignParticipantTeam(
          incidentId,
          participant.id,
          sessionToken,
          value.length > 0 ? value : null,
        ),
      `${participant.displayName}'s team updated.`,
    );
  }

  function leave() {
    if (!sessionToken || !self) return;
    if (!window.confirm('Leave this incident? You will need a new invite to rejoin.')) return;
    void runRosterAction(
      () => leaveIncident(incidentId, sessionToken),
      'You left the incident.',
    ).then((succeeded) => {
      if (succeeded) navigate('/');
    });
  }

  function remove(participant: IncidentStateParticipant) {
    if (!sessionToken) return;
    if (!window.confirm(`Remove ${participant.displayName} from this incident?`)) return;
    void runRosterAction(
      () => removeIncidentParticipant(incidentId, participant.id, sessionToken),
      `${participant.displayName} removed from the incident.`,
    );
  }

  function renderParticipant(participant: IncidentStateParticipant, index: number) {
    const isLeft = participant.leftAt !== null;
    const canEdit = canManage && !isLeft && participant.role !== 'owner';
    const livePresence = presenceMeta[participant.id];
    return (
      <article
        className={[
          'person-row',
          'roster-person-row',
          isLeft ? 'person-row-left' : '',
          !isLeft && participant.presenceStatus === 'disconnected' ? 'person-row-disconnected' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-visibility={livePresence?.visibility}
        key={participant.id}
      >
        <span className={`avatar avatar-${avatarColors[index % avatarColors.length]}`}>
          {initials(participant.displayName)}
        </span>
        <span className="person-copy roster-person-copy">
          <strong>{participant.displayName}</strong>
          <small>
            <span className={`role-badge role-${participant.role}`}>
              {roleLabel(participant.role)}
            </span>
            <Icon name={deviceIcon(participant.deviceKind)} size={14} />
            {isLeft && <span>Left at {formatLeftTime(participant.leftAt!)}</span>}
            {participant.position ? (
              <span>Position {positionAge(participant.position.recordedAt, now)}</span>
            ) : (
              <span>Position —</span>
            )}
            {participant.position && (
              <span>{formatDistance(distanceMeters(incidentLocation, participant.position))}</span>
            )}
            {!participant.position && <span>Distance —</span>}
            {participant.batteryPercent !== null && (
              <span className="roster-battery">
                <Icon name="battery" size={14} /> {participant.batteryPercent}%
              </span>
            )}
            {participant.joinMs !== null && (
              <span>Map in {(participant.joinMs / 1000).toFixed(1)}s</span>
            )}
          </small>
        </span>
        <FreshnessBadge
          state={
            isLeft
              ? 'disconnected'
              : participant.presenceStatus === 'connected'
                ? 'live'
                : 'disconnected'
          }
        />
        {(participant.isSelf || canEdit) && (
          <details className="person-actions">
            <summary
              className="person-action-trigger"
              aria-label={`Actions for ${participant.displayName}`}
            >
              <Icon name="more" size={18} />
            </summary>
            <div className="person-action-menu">
              {canEdit && (
                <>
                  <label>
                    Role
                    <select
                      value={participant.role}
                      onChange={(event) => changeRole(participant, event.target.value)}
                    >
                      {assignableRoles.map((role) => (
                        <option key={role} value={role}>
                          {roleLabel(role)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Team / crew
                    <select
                      value={participant.team ?? ''}
                      onChange={(event) => changeTeam(participant, event.target.value)}
                    >
                      <option value="">Unassigned</option>
                      {Array.from(rosterTeams.keys())
                        .sort((left, right) => left.localeCompare(right))
                        .map((team) => (
                          <option key={team} value={team}>
                            {team}
                          </option>
                        ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="text-button roster-remove"
                    onClick={() => remove(participant)}
                  >
                    Remove participant
                  </button>
                </>
              )}
              {participant.isSelf && (
                <button type="button" className="text-button roster-leave" onClick={leave}>
                  Leave incident
                </button>
              )}
            </div>
          </details>
        )}
      </article>
    );
  }

  function renderGroups(groupedParticipants: IncidentStateParticipant[]) {
    return groupByOrganizationAndTeam(groupedParticipants).map(
      ({ organization, teams: groups }) => (
        <section className="roster-organization" key={organization}>
          <h3>{organization}</h3>
          {groups.map(({ team, members }) => (
            <div className="roster-team-group" key={`${organization}-${team}`}>
              <h4>{team}</h4>
              {members.map((participant, index) => renderParticipant(participant, index))}
            </div>
          ))}
        </section>
      ),
    );
  }

  return (
    <section className="panel-section people-panel people-roster">
      <div className="panel-section-heading">
        <div>
          <h2>People</h2>
          <span className="panel-subtitle">
            {activeParticipants.length} active · {leftParticipants.length} left
          </span>
        </div>
        {canManage && (
          <button
            className="button button-secondary roster-create-team"
            type="button"
            onClick={() => setCreatingTeam((open) => !open)}
          >
            + Team
          </button>
        )}
      </div>

      <div className="roster-filters" role="group" aria-label="Filter people">
        {filters.map(({ value, label }) => (
          <button
            type="button"
            className={filter === value ? 'selected' : ''}
            key={value}
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {creatingTeam && (
        <form className="roster-create-form" onSubmit={createTeam}>
          <label htmlFor="new-incident-team">New team name</label>
          <div>
            <input
              id="new-incident-team"
              maxLength={80}
              value={teamName}
              onChange={(event) => setTeamName(event.target.value)}
              placeholder="e.g. Crew 1 East"
              required
            />
            <button type="submit" className="button button-primary" disabled={!teamName.trim()}>
              Create
            </button>
          </div>
        </form>
      )}

      {canManage && rosterTeams.size > 0 && (
        <div className="roster-team-counts" aria-label="Team live headcounts">
          {Array.from(rosterTeams.values())
            .sort((left, right) => left.name.localeCompare(right.name))
            .map((team) => (
              <span className="roster-team-chip" key={team.name}>
                {team.name}: {liveCounts.get(team.name) ?? 0}/{teamCounts.get(team.name) ?? 0} live
              </span>
            ))}
        </div>
      )}

      <div className="people-list roster-list">
        {filter !== 'left' && visibleParticipants.length > 0 && renderGroups(visibleParticipants)}
        {filter === 'all' && leftParticipants.length > 0 && (
          <section className="roster-left-group">
            <h3>Left</h3>
            {renderGroups(leftParticipants)}
          </section>
        )}
        {filter === 'left' && leftParticipants.length > 0 && renderGroups(leftParticipants)}
        {visibleParticipants.length === 0 &&
          (filter !== 'all' || leftParticipants.length === 0) && (
            <p className="panel-empty-state">No people match this filter.</p>
          )}
      </div>
    </section>
  );
}
