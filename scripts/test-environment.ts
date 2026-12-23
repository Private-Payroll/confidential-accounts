/** The testkit environment of a network, reached at the endpoints of the network's one record, for every script with a wallet. */
import { EnvVarRemoteTestEnvironment } from '@midnightntwrk/testkit-js';
import { endpointsOf, shownAddress, websocketNodeOf } from 'vaults-core/core/networks.js';
import type { NetworkName } from 'vaults-core/midnight/network.js';

import { settingOrProjectToken } from '../src/network-setting.js';

/** Sets the variables `EnvVarRemoteTestEnvironment` reads: testkit's own classes carry their own hosts and no token. */
function exportTestkitEnv(name: string): Record<string, string> {
  const e = endpointsOf(name, settingOrProjectToken());
  const vars: Record<string, string> = {
    MN_TEST_NETWORK_ID: name,
    MN_TEST_WALLET_NETWORK_ID: name,
    MN_TEST_INDEXER: e.indexer,
    MN_TEST_INDEXER_WS: e.indexerWs,
    MN_TEST_NODE: e.node,
    MN_TEST_NODE_WS: websocketNodeOf(e)
  };
  if (e.faucet !== null) vars.MN_TEST_FAUCET = e.faucet;
  for (const [k, v] of Object.entries(vars)) process.env[k] = v;
  return vars;
}

/** A logger that says nothing, for a script that prints its own lines. */
export const QUIET_LOGGER = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
  trace: () => undefined,
  fatal: () => undefined,
  silent: () => undefined,
  level: 'silent',
  child() {
    return this;
  }
};

/** Whether a proof server answers on this machine's `port`; nothing is proved. */
export async function proofServerAnswers(port: number): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(4000) })).ok;
  } catch {
    return false; // no answer is what this asks about
  }
}

type Logger = ConstructorParameters<typeof EnvVarRemoteTestEnvironment>[0];

/* The scripts hand in quiet loggers holding only what the testkit calls, not all of its logger's type. */
const isLogger = (logger: object): logger is Logger => 'info' in logger && 'warn' in logger && 'error' in logger;

export type EnvironmentChoice = {
  env: EnvVarRemoteTestEnvironment;
  /** Which endpoints it was built with, for the log, each without its query so no project token is printed. */
  how: string;
};

/** The testkit environment of `network`, and which endpoints it reaches, so a run says which chain it talks to. */
export function testEnvironmentFor(network: NetworkName, logger: object): EnvironmentChoice {
  if (!isLogger(logger)) throw new Error('a test environment is built with a logger, and this is not one.');
  const vars = exportTestkitEnv(network);
  return {
    env: new EnvVarRemoteTestEnvironment(logger),
    how:
      `"${network}", reached at the endpoints its record names:\n` +
      `      node    ${shownAddress(vars.MN_TEST_NODE!)}\n` +
      `      indexer ${shownAddress(vars.MN_TEST_INDEXER!)}` +
      (vars.MN_TEST_FAUCET ? `\n      faucet  ${shownAddress(vars.MN_TEST_FAUCET)}` : '')
  };
}

/** What a failed health check says, naming the endpoint it asked without its query, where a project token travels. */
export function healthCheckFailure(e: unknown): string {
  const message = (e instanceof Error ? e.message : String(e)).split('\n')[0]!;
  const config: unknown = e instanceof Error && 'config' in e ? e.config : undefined;
  const url = typeof config === 'object' && config !== null && 'url' in config ? config.url : undefined;
  if (typeof url !== 'string') return message;
  let where = url.split('?')[0]!;
  try {
    const u = new URL(url);
    where = `${u.host}${u.pathname}`;
  } catch {
    /* the bare form above */
  }
  return `${message}, from ${where}`;
}

/** The codes a request carries when it was dropped or not answered in time, by Node and by the client testkit uses. */
const DROPPED: ReadonlySet<unknown> = new Set(['ECONNABORTED', 'ECONNRESET', 'ETIMEDOUT']);
const BUSY: ReadonlySet<unknown> = new Set([502, 503, 504]);

/** Whether a failed health check is worth asking again: it was dropped, timed out, or a gateway answered that it is busy. */
export const looksTransient = (failure: unknown): boolean => {
  if (typeof failure !== 'object' || failure === null) return false;
  if ('code' in failure && DROPPED.has(failure.code)) return true;
  const response = 'response' in failure ? failure.response : undefined;
  return typeof response === 'object' && response !== null && 'status' in response && BUSY.has(response.status);
};

/** Starts a testkit environment, asking its health check again on a passing failure: its one second timeout is written into
 * testkit-js, and a public endpoint can be slower. */
export async function startEnvironment<Container, Started>(
  env: { start(container: Container): Promise<Started> },
  container: Container,
  note: (s: string) => void,
  attempts = 4
): Promise<Started> {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await env.start(container);
    } catch (e) {
      const why = healthCheckFailure(e);
      if (attempt === attempts || !looksTransient(e)) throw new Error(why, { cause: e });
      note(`  the environment health check failed (${why}) — attempt ${attempt} of ${attempts}, retrying`);
      note('  its timeout is one second and is written into the testkit, so it cannot be raised here');
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  throw new Error('unreachable');
}
