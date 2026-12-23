/** What midnight-js stamps on every transaction the service builds, each from its one place, and the provider set the service
 * builds: the compiled contract a vault's call reaches, and the artefacts read only through the pinned manifest. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  assertValidMidnightConfig,
  computeSha256Hex,
  ZkArtifactIntegrityError
} from '@midnightntwrk/midnight-js-utils';
import { accountModuleFor } from 'vaults-core/midnight/contract-modules.js';
import { INTENT_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import type { MidnightConfig } from 'vaults-core/midnight/ledger.js';
import { contractProviders, midnightProviders, transactionSettingsFor } from 'vaults-core/midnight/providers.js';
import { describe, expect, it } from 'vitest';

import { noCustomer, noSponsor } from '../wiring/unwired-seats.js';

const ACCOUNT = 'c45b42a29a08ded3c9400cab83d9454b83e122a953848aad1f97a36cd135d996';

describe('the settings every transaction is built with', () => {
  it('names the network by its record and lives as long as every transaction this application builds', () => {
    const settings = transactionSettingsFor('preprod');
    /* RED WHEN: a transaction is built for another network than the record names, and every address in it is refused. */
    expect(settings.networkId).toBe('preprod');
    /* RED WHEN: a transaction the SDK builds lives a different time from the ones this application builds, and the margins the service sends within no longer hold. */
    expect(settings.ttlSeconds * 1000).toBe(INTENT_LIFETIME_MS);
    /* RED WHEN: the settings are ones midnight-js refuses, and no transaction can be built at all. */
    expect(() => assertValidMidnightConfig(settings)).not.toThrow();
  });

  it('refuses a network there is no record for', () => {
    /* RED WHEN: a network nobody has written a record for is passed to midnight-js, and a transaction is built for it. */
    expect(() => transactionSettingsFor('devnet')).toThrow(
      /"devnet" is not a network this application has a record for/
    );
  });
});

describe('the provider set the service builds', () => {
  const bundle = (contractModules?: ReturnType<typeof accountModuleFor>) => ({
    config: {
      networkId: 'preprod',
      indexerUrl: 'http://indexer.invalid/api/v4/graphql',
      indexerWsUrl: 'ws://indexer.invalid/api/v4/graphql/ws',
      proverUrl: 'http://prover.invalid',
      nodeUrl: 'http://node.invalid',
      zkConfigPath: '',
      privateStateId: 'ps'
    } as MidnightConfig,
    customer: {
      ...noCustomer('nothing is balanced in this test'),
      coinPublicKey: () => 'c',
      encryptionPublicKey: () => 'e'
    },
    sponsor: noSponsor('nothing is paid for in this test'),
    artifactsPath: mkdtempSync(join(tmpdir(), 'artefacts-')),
    privateStateId: 'ps',
    storagePassword: async () => 'not-a-secret: a test literal',
    ...(contractModules === undefined ? {} : { contractModules })
  });

  it("carries the network's settings and builds only for ledger 9", async () => {
    const p = await midnightProviders(bundle());
    /* RED WHEN: the provider set carries no settings, and midnight-js refuses every operation before it starts. */
    expect(p.config).toEqual(transactionSettingsFor('preprod'));
    /*
     * RED WHEN: the balance or the submission claims an era it cannot carry, and an operation is refused only after
     * its proof. The proof server proves either era, so the set as a whole carries ledger 9 alone.
     */
    expect([
      p.proofProvider.supportedEras.includes('v9'),
      p.walletProvider.supportedEras,
      p.midnightProvider.supportedEras
    ]).toEqual([true, ['v9'], ['v9']]);
  });

  it("a vault's provider set reaches its account's contract, and an account's reaches none", async () => {
    const modules = accountModuleFor(ACCOUNT);
    /* RED WHEN: a vault's cross-contract call is built with no module for its account, and every payment fails naming the call. */
    expect((await midnightProviders(bundle(modules))).contractModuleProvider).toBe(modules);
    expect('contractModuleProvider' in (await midnightProviders(bundle()))).toBe(false);
  });
});

describe("the service's compiled artefacts, pinned to the release", () => {
  /* One key file and the manifest certifying it, laid out as the compiler writes them. */
  const built = () => {
    const dir = mkdtempSync(join(tmpdir(), 'pinned-'));
    const key = Uint8Array.from([1, 2, 3]);
    for (const d of ['keys', 'compiler']) mkdirSync(join(dir, d));
    writeFileSync(join(dir, 'keys', 'approve.verifier'), key);
    const manifest = new TextEncoder().encode(
      JSON.stringify({
        'manifest-version': '1',
        keys: { type: 'directory', 'approve.verifier': { type: 'file', size: key.length, hash: computeSha256Hex(key) } }
      })
    );
    writeFileSync(join(dir, 'compiler', 'contract-manifest.json'), manifest);
    return { dir, pin: computeSha256Hex(manifest) };
  };
  const providersOver = (artifactsPath: string, expectedManifestHash?: string) =>
    contractProviders({
      config: {
        networkId: 'preprod',
        proverUrl: 'http://prover.invalid',
        indexerUrl: 'http://indexer.invalid',
        indexerWsUrl: 'ws://indexer.invalid'
      },
      artifactsPath,
      privateStateId: 'ps',
      storagePassword: async () => 'not-a-secret: a test literal',
      expectedManifestHash
    });

  it('reads a key through the manifest it is pinned to, and refuses artefacts whose manifest is not the pinned one', async () => {
    const { dir, pin } = built();
    expect([...(await (await providersOver(dir, pin)).zkConfigProvider.getVerifierKey('approve'))]).toEqual([1, 2, 3]);
    /* RED WHEN: the pin is not handed to the provider, and a manifest swapped with its artefacts is believed. */
    await expect(
      (await providersOver(dir, '00'.repeat(32))).zkConfigProvider.getVerifierKey('approve')
    ).rejects.toBeInstanceOf(ZkArtifactIntegrityError);
  });
});
