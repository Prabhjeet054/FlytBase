import { useMemo, useState } from 'react';
import { Icon } from '../components/Icon';
import {
  ORG_COLORS,
  ORG_LABELS,
  findOnMap,
  orgKey,
  type FindResult,
  type MapPerson,
  type OrgKey,
  type PeopleFilter,
} from './peopleModel';

function toggle<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

/** Filter chips (organisation, team, only not live) and a "Find" box that flies to a match. */
export function PeopleFilterBar({
  people,
  filter,
  onChange,
  onFind,
}: {
  people: readonly MapPerson[];
  filter: PeopleFilter;
  onChange: (next: PeopleFilter) => void;
  onFind: (result: FindResult) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const orgs = useMemo(
    () => Array.from(new Set(people.map((person) => orgKey(person.organization)))).sort(),
    [people],
  );
  const teams = useMemo(
    () =>
      Array.from(new Set(people.flatMap((person) => (person.team ? [person.team] : [])))).sort(),
    [people],
  );
  const results = findOnMap(people, query);
  const active = filter.orgs.length + filter.teams.length + (filter.onlyNotLive ? 1 : 0);

  function choose(result: FindResult) {
    onFind(result);
    setQuery('');
  }

  return (
    <div className="people-filter-bar" aria-label="People filters">
      <form
        className="people-find"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          if (results[0]) choose(results[0]);
        }}
      >
        <Icon name="search" size={15} />
        <label className="sr-only" htmlFor="people-find-input">
          Find a person, team or organisation
        </label>
        <input
          id="people-find-input"
          placeholder="Find name, team, org…"
          value={query}
          autoComplete="off"
          onChange={(event) => setQuery(event.target.value)}
        />
        {results.length > 0 && (
          <ul className="people-find-results" role="listbox" aria-label="Find results">
            {results.map((result) => (
              <li key={`${result.kind}:${result.label}`}>
                <button type="button" role="option" aria-selected={false} onClick={() => choose(result)}>
                  <small>{result.kind}</small> {result.label}
                </button>
              </li>
            ))}
          </ul>
        )}
      </form>
      <button
        type="button"
        className={`people-filter-toggle ${active > 0 ? 'active' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="people" size={15} /> Filter{active > 0 ? ` · ${active}` : ''}
      </button>
      {open && (
        <div className="people-filter-chips" role="group" aria-label="Filter people on the map">
          {orgs.map((org: OrgKey) => (
            <button
              type="button"
              key={org}
              className="filter-chip"
              aria-pressed={filter.orgs.includes(org)}
              onClick={() => onChange({ ...filter, orgs: toggle(filter.orgs, org) })}
            >
              <i style={{ background: ORG_COLORS[org] }} /> {ORG_LABELS[org]}
            </button>
          ))}
          {teams.map((team) => (
            <button
              type="button"
              key={team}
              className="filter-chip"
              aria-pressed={filter.teams.includes(team)}
              onClick={() => onChange({ ...filter, teams: toggle(filter.teams, team) })}
            >
              {team}
            </button>
          ))}
          <button
            type="button"
            className="filter-chip"
            aria-pressed={filter.onlyNotLive}
            onClick={() => onChange({ ...filter, onlyNotLive: !filter.onlyNotLive })}
          >
            Only not live
          </button>
        </div>
      )}
    </div>
  );
}
