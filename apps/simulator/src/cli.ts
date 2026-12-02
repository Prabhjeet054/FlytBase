import { runCli } from './scenario/cli.js';

runCli(process.argv.slice(2)).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'scenario failed';
  console.error(`[scenario] ${message}`);
  process.exit(1);
});
