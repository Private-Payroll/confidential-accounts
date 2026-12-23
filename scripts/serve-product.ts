/**
 * Starts the product, the server then the application and the wallet, for both commands that start it.
 * Nothing here can give the server a wallet: handing one over is the wallet-holding command's own step, taken first.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { settingsFrom } from '../src/settings.js';
import type { PageStart } from './serve-rules.js';

const children: ChildProcess[] = [];
const alsoStopped: (() => void)[] = [];

/** Stops `stop`'s server with the pages on exit; `stop` cannot wait, since a process that is exiting does not. */
export const stopOnExit = (stop: () => void): void => {
  alsoStopped.push(stop);
};

/** Stop every page this process started, and every server handed to `stopOnExit`. */
export const stopChildren = (): void => {
  for (const c of children) {
    try {
      c.kill('SIGTERM');
    } catch {
      /* gone */
    }
  }
  for (const stop of alsoStopped) {
    try {
      stop();
    } catch {
      /* gone */
    }
  }
};

let installed = false;
/** Closing the command stops everything it started: a page left without its server answers every press with an error. */
export function stopEverythingOnExit(): void {
  if (installed) return;
  installed = true;
  process.on('exit', stopChildren);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(sig, () => {
      stopChildren();
      process.exit(130);
    });
  }
}

/**
 * Loads the server in this process for what loading it does, waits for it to answer, and answers what it says it runs.
 * @returns `said` is `''` when it never answered.
 */
export async function startTheServer(root: string): Promise<{ said: string; port: number }> {
  await import(pathToFileURL(join(root, 'src', 'server', 'index.ts')).href);
  const { PORT: port } = settingsFrom();
  let said = '';
  for (let i = 0; i < 30 && !said; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
      said = String((await r.json())?.ledger ?? '');
    } catch {
      /* not listening yet */
    }
  }
  return { said, port };
}

/** Starts each page on this machine's loopback on its planned port: a page on the next free port is on an origin nothing knows. */
export function startThePages(root: string, starts: readonly PageStart[], env: NodeJS.ProcessEnv): ChildProcess[] {
  const started: ChildProcess[] = [];
  for (const { command } of starts) {
    const [bin, ...args] = command;
    const exe = bin.includes('/') ? join(root, bin) : bin;
    const child = spawn(exe, args, { cwd: root, env, stdio: 'inherit' });
    children.push(child);
    started.push(child);
  }
  /* In the order of `starts`, so a caller can tell which page a process is. */
  return started;
}
