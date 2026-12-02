import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expectedOutcomes, formatScenarioTime } from './format.js';
import type { ScenarioHost } from './host.js';
import type { ExpectedOutcomesFile, Scenario, ScenarioAction } from './types.js';

export interface RunOptions {
  scenario: Scenario;
  speed: number;
  host: ScenarioHost;
  outcomesPath?: string;
  schedule?: (fn: () => void, wallMs: number) => void;
}

export function runScenario(options: RunOptions): Promise<ExpectedOutcomesFile> {
  const speed = Math.max(0.001, options.speed);
  const file = expectedOutcomes(options.scenario, speed);
  if (options.outcomesPath) {
    mkdirSync(dirname(options.outcomesPath), { recursive: true });
    writeFileSync(options.outcomesPath, `${JSON.stringify(file, null, 2)}\n`);
  }
  const schedule = options.schedule ?? ((fn, wallMs) => void setTimeout(fn, wallMs));
  const steps = [...options.scenario.steps].sort((a, b) => a.atMs - b.atMs);
  const jobs = steps.length + options.scenario.bots.length;
  if (jobs === 0) return Promise.resolve(file);

  return new Promise((resolve) => {
    let left = jobs;
    const finish = () => {
      left -= 1;
      if (left === 0) resolve(file);
    };
    for (const step of steps) {
      schedule(() => {
        const line = `${formatScenarioTime(step.atMs)} ${describeAction(step.action)}${step.outcome ? ` — ${step.outcome}` : ''}`;
        options.host.log(line);
        options.host.apply(step.action, speed, (fn, wallMs) => schedule(fn, wallMs));
        finish();
      }, step.atMs / speed);
    }
    for (const bot of options.scenario.bots) {
      schedule(() => {
        options.host.log(`${formatScenarioTime(bot.joinAtMs)} bot ${bot.id} joins via invite`);
        options.host.startBot(bot, bot.joinAtMs);
        finish();
      }, bot.joinAtMs / speed);
    }
  });
}

export type { ExpectedOutcomesFile };

function describeAction(action: ScenarioAction): string {
  switch (action.type) {
    case 'spawn_drone':
    case 'takeoff':
    case 'launch_drone':
    case 'drain_battery':
    case 'link_loss':
      return `${action.type} ${action.drone}`;
    case 'fly':
    case 'orbit':
      return `${action.type} ${action.drone}`;
    case 'freeze_stream':
      return `freeze_stream ${action.drone} ${action.streamId} ${action.durationMs}ms`;
    case 'detection':
      return `detection ${action.label}`;
    case 'water_level':
      return `water_level_cm ${action.cm}`;
    case 'add_person':
      return `add_person ${action.id}`;
    case 'start_fire':
      return 'start_fire';
    case 'grow_fire':
      return `grow_fire x${action.scale}`;
    case 'change_wind':
      return 'change_wind';
    case 'spawn_bots':
      return 'spawn_bots';
    default:
      return 'step';
  }
}
