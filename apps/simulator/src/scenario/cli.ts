import { fileURLToPath } from 'node:url';
import { DroneSimulatorService } from '../csiClient.js';
import { createLiveHost } from './host.js';
import { loadScenario } from './scenarios/index.js';
import { runScenario } from './runner.js';

export interface SimRunArgs {
  scenario: string;
  incidentId: string;
  inviteUrl: string;
  speed: number;
  outcomesPath: string;
  csiUrl: string;
  simApiKey: string;
}

export function parseSimArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): SimRunArgs {
  const [command, scenario, ...rest] = argv;
  if (command !== 'run' || !scenario) {
    throw new Error('Usage: pnpm sim run <scenario> --incident <id> --invite <url> --speed <n>');
  }
  const flags = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 1) {
    const key = rest[index];
    if (!key?.startsWith('--')) continue;
    const value = rest[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${key}`);
    }
    flags.set(key, value);
    index += 1;
  }
  const speed = Number(flags.get('--speed') ?? '1');
  if (!Number.isFinite(speed) || speed <= 0) throw new Error('--speed must be a positive number');
  const incidentId = flags.get('--incident') ?? '';
  const inviteUrl = flags.get('--invite') ?? '';
  if (!incidentId || !inviteUrl) {
    throw new Error('Provide --incident and --invite');
  }
  const outcomesPath =
    flags.get('--outcomes') ??
    fileURLToPath(new URL(`../../test-output/${scenario}-expected.json`, import.meta.url));
  return {
    scenario,
    incidentId,
    inviteUrl,
    speed,
    outcomesPath,
    csiUrl: flags.get('--csi') ?? env.CSI_URL ?? 'ws://127.0.0.1:3001/csi',
    simApiKey: flags.get('--sim-key') ?? env.SIM_API_KEY ?? 'change-me',
  };
}

export async function runCli(argv: string[]): Promise<void> {
  const args = parseSimArgs(argv);
  const scenario = loadScenario(args.scenario);
  const service = new DroneSimulatorService({
    csiUrl: args.csiUrl,
    simApiKey: args.simApiKey,
    telemetryHz: 2,
    videoHz: 2,
    autoConnect: true,
    autoStartTimers: true,
  });
  const host = createLiveHost(service, args.inviteUrl, args.speed);
  console.log(
    `[scenario] ${scenario.id} incident=${args.incidentId} speed=${args.speed} outcomes=${args.outcomesPath}`,
  );
  try {
    await runScenario({
      scenario,
      speed: args.speed,
      host,
      outcomesPath: args.outcomesPath,
    });
  } finally {
    host.close();
    await service.close();
  }
}
