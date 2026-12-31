/** What the indexer client brings with it, measured by asking the bundler what a production build of it loads, and the
 * addresses a wallet reports that are refused before anything is read. */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { describe, expect, it } from 'vitest';

import { publicDataProviderFor, refuseEndpointsThatCannotWork } from './public-data.js';

const REPO = fileURLToPath(new URL('../../..', import.meta.url));

/** The packages that carry WebAssembly, whose glue has another extension, and any binary from somewhere else. */
const WEBASSEMBLY = /@midnightntwrk[/\\](?:ledger-v9|onchain-runtime-v4)|\.wasm(\?|$)/;

/** Builds one module for production and says which WebAssembly packages it reaches. `NODE_ENV` is set for the build and put
 * back, because the build tool reads it first and the test runner has set it. */
const packagesReachedBy = async (file: string): Promise<string[]> => {
  const out = mkdtempSync(join(tmpdir(), 'mn-reach-out-'));
  const cacheDir = mkdtempSync(join(tmpdir(), 'mn-reach-cache-'));
  const modules = new Set<string>();
  const wasEnv = process.env.NODE_ENV;

  try {
    process.env.NODE_ENV = 'production';
    await build({
      configFile: false,
      root: REPO,
      mode: 'production',
      cacheDir,
      logLevel: 'silent',
      build: {
        outDir: out,
        emptyOutDir: true,
        lib: { entry: join(REPO, file), formats: ['es'], fileName: 'probe' }
      },
      plugins: [
        {
          name: 'record-the-graph',
          moduleParsed(info: { id: string }) {
            modules.add(info.id);
          }
        }
      ]
    });
  } finally {
    process.env.NODE_ENV = wasEnv;
  }

  const reached = [...modules]
    .filter((id) => WEBASSEMBLY.test(id))
    .map((id) => id.replace(/^.*node_modules[/\\](@midnight-?ntwrk[/\\][^/\\]+)[/\\].*$/, '$1'));
  return [...new Set(reached)].sort();
};

describe('what the indexer client brings with it', () => {
  it("REACHES THE WALLET SDK'S LEDGER, which is why it cannot live in the page", { timeout: 180_000 }, async () => {
    const reached = await packagesReachedBy(join('packages', 'web-shared', 'src', 'public-data.ts'));

    expect(
      reached,
      "the reader for the contract's public state no longer reaches the wallet SDK's ledger. " +
        'If that is true, this reader could live in the page after all and the reason it is ' +
        'kept off the page has gone - read what changed before changing this list'
    )
      /* Both ledgers' runtimes: the reader decodes what the chain served under either ledger. */
      .toEqual([
        '@midnight-ntwrk/onchain-runtime-v3',
        '@midnightntwrk/ledger-v8',
        '@midnightntwrk/ledger-v9',
        '@midnightntwrk/onchain-runtime-v4'
      ]);
  });

  /* The control for the case above: a measurement that matched everything would say the same of any module. */
  it(
    "and the reader of a contract's runtime version reaches none of it, through the same measurement",
    { timeout: 180_000 },
    async () => {
      const reached = await packagesReachedBy(join('packages', 'web-shared', 'src', 'zk-config.ts'));

      expect(
        reached,
        'the reader of a compiled manifest has started reaching WebAssembly. It imports nothing, and that is what keeps it loadable anywhere'
      ).toEqual([]);
    }
  );

  /* It is loaded wherever a call is assembled, and takes the contract's record as a type only. */
  it("and neither does the one that composes a signer's own record", { timeout: 180_000 }, async () => {
    const reached = await packagesReachedBy(join('packages', 'web-shared', 'src', 'private-state.ts'));

    expect(
      reached,
      "the module that composes a call's private record has started reaching WebAssembly. It " +
        "takes the contract's record as a type only, and that is what keeps it loadable on " +
        'whichever thread a call is assembled on'
    ).toEqual([]);
  });
});

describe('the endpoints a wallet reports', () => {
  const good = {
    indexerUri: 'https://indexer.example/api/v1/graphql',
    indexerWsUri: 'wss://indexer.example/api/v1/graphql/ws'
  };

  it('accepts what a wallet actually reports', () => {
    expect(() => refuseEndpointsThatCannotWork(good)).not.toThrow();
  });

  it('accepts the plain-http pair a local node reports', () => {
    expect(() =>
      refuseEndpointsThatCannotWork({
        indexerUri: 'http://localhost:8088/api/v1/graphql',
        indexerWsUri: 'ws://localhost:8088/api/v1/graphql/ws'
      })
    ).not.toThrow();
  });

  it.each([
    ['', good.indexerWsUri],
    [good.indexerUri, '']
  ])('refuses when the wallet named nothing (%s, %s)', (indexerUri, indexerWsUri) => {
    expect(() => refuseEndpointsThatCannotWork({ indexerUri, indexerWsUri })).toThrow(/did not say which indexer/);
  });

  it('refuses a read address that is not an HTTP one', () => {
    expect(() => refuseEndpointsThatCannotWork({ ...good, indexerUri: 'wss://indexer.example/graphql' })).toThrow(
      /not an address this can read from over HTTP/
    );
  });

  it('refuses a read address that is not an address at all', () => {
    expect(() => refuseEndpointsThatCannotWork({ ...good, indexerUri: 'indexer.example' })).toThrow(
      /not an address this can read from over HTTP/
    );
  });

  /* The easiest one to get wrong: the two fields differ by four characters. */
  it('refuses an http address in the subscription slot, in words a reader can act on', () => {
    expect(() => refuseEndpointsThatCannotWork({ ...good, indexerWsUri: good.indexerUri })).toThrow(
      /not a websocket address/
    );
  });

  it('will not build a reader from endpoints it has refused', async () => {
    await expect(publicDataProviderFor({ indexerUri: '', indexerWsUri: '' })).rejects.toThrow(
      /did not say which indexer/
    );
  });
});
