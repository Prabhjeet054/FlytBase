import { sharedPackageName } from '@lir/shared';
import { startCockpitServer } from './cockpitServer.js';
import { DroneSimulatorService } from './csiClient.js';

function readNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function main(): Promise<void> {
  const mode = process.env.SIMULATOR_MODE ?? 'normal';
  const serverPort = readNumberEnv('PORT', 3001);
  const csiUrl = process.env.CSI_URL ?? `ws://127.0.0.1:${serverPort}/csi`;
  const simApiKey = process.env.SIM_API_KEY ?? 'change-me';
  const telemetryHz = readNumberEnv('TELEMETRY_HZ', 5);
  const videoHz = readNumberEnv('VIDEO_HZ', mode === 'test' ? 1 : 2);
  const cockpitPort = readNumberEnv('COCKPIT_PORT', 4100);
  const cockpitHost = process.env.COCKPIT_HOST ?? '127.0.0.1';

  const service = new DroneSimulatorService({
    csiUrl,
    simApiKey,
    telemetryHz,
    videoHz,
    autoConnect: true,
    autoStartTimers: true,
  });

  const cockpit = await startCockpitServer({
    port: cockpitPort,
    host: cockpitHost,
    service,
  });

  console.log(
    `[simulator] ready (${sharedPackageName}, mode=${mode}, csi=${csiUrl}, cockpit=${cockpit.url}, telemetryHz=${telemetryHz})`,
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await cockpit.close();
    await service.close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown();
  });
  process.on('SIGTERM', () => {
    void shutdown();
  });
}

main().catch((error: unknown) => {
  console.error('[simulator] failed to start', error);
  process.exit(1);
});
