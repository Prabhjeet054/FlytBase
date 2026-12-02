import { chemicalFire } from './chemical-fire.js';
import { dataCentreBreakin } from './data-centre-breakin.js';
import { floodEstate } from './flood-estate.js';
import { parkSearch } from './park-search.js';
import type { Scenario } from '../types.js';

export const scenarios: Record<string, Scenario> = {
  [chemicalFire.id]: chemicalFire,
  [parkSearch.id]: parkSearch,
  [floodEstate.id]: floodEstate,
  [dataCentreBreakin.id]: dataCentreBreakin,
};

export function loadScenario(name: string): Scenario {
  const scenario = scenarios[name];
  if (!scenario) {
    throw new Error(`Unknown scenario "${name}". Known: ${Object.keys(scenarios).join(', ')}`);
  }
  return scenario;
}
