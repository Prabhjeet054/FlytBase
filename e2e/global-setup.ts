import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const e2eRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(e2eRoot, '..');
const baseURL = process.env.BASE_URL ?? 'http://127.0.0.1:4173';
const base = new URL(baseURL);
const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/live_incident';
const database = new URL(databaseUrl);
const serverPort = process.env.E2E_SERVER_PORT ?? '3001';
const serverURL = process.env.E2E_SERVER_URL ?? `http://127.0.0.1:${serverPort}`;
const serviceProcesses: ChildProcess[] = [];

interface ProcessOutput {
  process: ChildProcess;
  output: string;
}

async function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const child = spawn(command, args, { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';

  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
  }

  const exitCode = await new Promise<number>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolveExit(code ?? 1));
  });

  if (exitCode !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed (${exitCode}):\n${output}`);
  }
  return output;
}

function startProcess(
  label: string,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): ProcessOutput {
  const child = spawn(command, args, {
    cwd: repoRoot,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';

  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      output = `${output}${text}`.slice(-12_000);
      process.stdout.write(`[${label}] ${text}`);
    });
  }
  child.once('error', (error) => {
    output += `\n${error.message}`;
  });
  serviceProcesses.push(child);
  return {
    process: child,
    get output() {
      return output;
    },
  };
}

async function waitForProcessOutput(
  service: ProcessOutput,
  expression: RegExp,
  label: string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (expression.test(service.output)) return;
    if (service.process.exitCode !== null) {
      throw new Error(`${label} exited before becoming ready:\n${service.output}`);
    }
    await delay(100);
  }
  throw new Error(`${label} did not become ready in ${timeoutMs}ms:\n${service.output}`);
}

async function waitForHttp(url: string, label: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`${url} returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await delay(500);
  }
  throw new Error(`${label} did not become ready at ${url}`, { cause: lastError });
}

async function waitForPostgres(timeoutMs = 60_000): Promise<void> {
  const host = database.hostname || '127.0.0.1';
  const port = Number(database.port || 5432);
  const deadline = Date.now() + timeoutMs;
  let lastError: Error | undefined;

  while (Date.now() < deadline) {
    try {
      await new Promise<void>((resolveConnect, reject) => {
        const connection = createConnection({ host, port });
        connection.once('connect', () => {
          connection.end();
          resolveConnect();
        });
        connection.once('error', reject);
      });
      return;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await delay(500);
    }
  }
  throw new Error(`Postgres did not become reachable at ${host}:${port}`, { cause: lastError });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function stopProcess(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return;
  const signalGroup = (signal: NodeJS.Signals) => {
    if (process.platform !== 'win32') {
      process.kill(-child.pid!, signal);
    } else {
      child.kill(signal);
    }
  };

  const exited = new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));
  signalGroup('SIGTERM');
  await Promise.race([exited, delay(5_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    signalGroup('SIGKILL');
    await Promise.race([exited, delay(5_000)]);
  }
}

async function teardown(managedPostgres: boolean): Promise<void> {
  const failures: Error[] = [];
  for (const child of serviceProcesses.reverse()) {
    try {
      await stopProcess(child);
    } catch (error) {
      failures.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (managedPostgres) {
    try {
      await runCommand('docker', ['compose', 'down']);
    } catch (error) {
      failures.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Failed to tear down E2E services');
  }
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    PUBLIC_BASE_URL: base.origin,
    OPERATOR_PASSCODE: process.env.E2E_OPERATOR_PASSCODE ?? 'e2e-operator-passcode',
    OPERATOR_DISPLAY_NAME: process.env.OPERATOR_DISPLAY_NAME ?? 'Operator',
    SIM_API_KEY: process.env.E2E_SIM_API_KEY ?? 'e2e-simulator-key',
    SESSION_SECRET: process.env.E2E_SESSION_SECRET ?? 'e2e-session-secret-for-local-test-only',
    UPLOAD_DIR: process.env.E2E_UPLOAD_DIR ?? resolve(repoRoot, 'data/e2e-uploads'),
    VITE_API_URL: serverURL,
    PORT: serverPort,
    HOST: '0.0.0.0',
    SIMULATOR_MODE: 'test',
  };
  process.env.BASE_URL = baseURL;
  process.env.E2E_OPERATOR_PASSCODE = env.OPERATOR_PASSCODE;
  process.env.E2E_SERVER_URL = serverURL;

  const managesPostgres = process.env.E2E_EXTERNAL_POSTGRES !== 'true';
  let startedPostgres = false;

  try {
    if (managesPostgres) {
      const running = await runCommand('docker', [
        'compose',
        'ps',
        '--status',
        'running',
        '-q',
        'postgres',
      ]);
      if (!running.trim()) {
        startedPostgres = true;
        await runCommand('docker', ['compose', 'up', '-d', '--wait', 'postgres']);
      }
    }

    await waitForPostgres();
    await runCommand('pnpm', ['--filter', '@lir/server', 'db:deploy'], env);
    await runCommand('pnpm', ['--filter', '@lir/web', 'build'], env);
    mkdirSync(env.UPLOAD_DIR!, { recursive: true });

    startProcess('server', 'pnpm', ['--filter', '@lir/server', 'dev'], env);
    await waitForHttp(`${serverURL}/health`, 'API server');

    const webPort = base.port || '4173';
    startProcess(
      'web',
      'pnpm',
      [
        '--filter',
        '@lir/web',
        'exec',
        'vite',
        'preview',
        '--host',
        '0.0.0.0',
        '--port',
        webPort,
        '--strictPort',
      ],
      env,
    );
    await waitForHttp(baseURL, 'web preview');

    const simulator = startProcess('simulator', 'pnpm', ['--filter', '@lir/simulator', 'dev'], env);
    await waitForProcessOutput(simulator, /\[simulator\] ready/, 'Simulator');

    return () => teardown(startedPostgres);
  } catch (setupError) {
    try {
      await teardown(startedPostgres);
    } catch (teardownError) {
      throw new AggregateError([setupError, teardownError], 'E2E setup and cleanup both failed', {
        cause: teardownError,
      });
    }
    throw new Error('E2E setup failed', { cause: setupError });
  }
}
