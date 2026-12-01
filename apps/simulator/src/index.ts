import { SHARED_OK, sharedPackageName } from '@lir/shared';

console.log(`[simulator] ready (${sharedPackageName}, SHARED_OK=${String(SHARED_OK)})`);

// Placeholder. Drone adapters and participant bots replace this timer.
setInterval(() => undefined, 60_000);
