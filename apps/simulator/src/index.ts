import { SHARED_OK, sharedPackageName } from '@lir/shared';

const mode = process.env.SIMULATOR_MODE ?? 'normal';
console.log(
  `[simulator] ready (${sharedPackageName}, SHARED_OK=${String(SHARED_OK)}, mode=${mode})`,
);

// Placeholder. Drone adapters and participant bots replace this timer.
setInterval(() => undefined, 60_000);
