/** The deployment's facts refuse rather than guess: each refusal is reached by handing in a value, not a disk. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NETWORK } from 'midnight-identity/network';
import { describe, expect, it } from 'vitest';

import { deployment, deploymentRecordPath, resolveDeployment, storeDir } from './deployment.js';

const ENDPOINTS = {
  indexerUrl: 'https://indexer.example/api/v4/graphql',
  indexerWsUrl: 'wss://indexer.example/api/v4/graphql/ws',
  nodeUrl: 'https://rpc.example'
};

const good = {
  network: NETWORK,
  record: { network: NETWORK, contractAddress: 'bcb61fef' },
  recordPath: `/somewhere/.midnight/${NETWORK}-contract.json`,
  endpoints: ENDPOINTS,
  proverUrl: 'http://prover.invalid:1',
  stateRoot: '/somewhere',
  zkConfigPath: '/somewhere/contracts/managed',
  vaultZkConfigPath: '/somewhere/contracts/managed-vault'
};

describe('a deployment resolves from one place or it refuses', () => {
  it('resolves when every fact has its one home', () => {
    const d = resolveDeployment(good);
    expect(d.contractAddress).toBe('bcb61fef');
    expect(d.network).toBe(NETWORK);
    expect(d.indexerUrl).toBe(ENDPOINTS.indexerUrl);
    expect(d.proverUrl).toBe('http://prover.invalid:1');
    expect(d.privateStateId).toBe(`confidential-accounts-${NETWORK}`);
  });

  // RED WHEN the vault's assets are derived from, or equal to, the account's: it would check another contract's keys.
  it("the account's compiled assets and the vault's are different directories", () => {
    const d = resolveDeployment(good);
    expect(d.zkConfigPath).toBe('/somewhere/contracts/managed');
    expect(d.vaultZkConfigPath).toBe('/somewhere/contracts/managed-vault');
  });

  /*
   * RED WHEN a path of a network's store is built outside that network's store folder, or two networks share one
   * folder: a run on one network would then read or write another network's records and seeds.
   */
  it("every file of a network's store is in that network's own folder, and no two networks share one", () => {
    expect(storeDir('/r', 'preprod')).toBe(join('/r', '.midnight', 'preprod'));
    expect(storeDir('/r', 'preview')).not.toBe(storeDir('/r', NETWORK));
    expect(deploymentRecordPath('/r', 'preprod')).toBe(join(storeDir('/r', 'preprod'), 'preprod-contract.json'));
    expect(resolveDeployment(good).sealedStateRoot).toBe(join(storeDir('/somewhere', NETWORK), 'sealed'));
  });

  it('the sealed root and the private state id both name the network', () => {
    const compiled = resolveDeployment(good);
    const preview = resolveDeployment({
      ...good,
      network: 'preview',
      record: { network: 'preview', contractAddress: 'bcb61fef' }
    });
    expect(compiled.sealedStateRoot).not.toBe(preview.sealedStateRoot);
    expect(compiled.sealedStateRoot).toContain(NETWORK);
    expect(preview.sealedStateRoot).toContain('preview');
    expect(compiled.privateStateId).not.toBe(preview.privateStateId);
  });

  // RED WHEN a missing record is refused, or read as present: this service deploys none, so a new network has none.
  it('resolves with no address when no deployment has been recorded', () => {
    const d = resolveDeployment({ ...good, record: null });
    expect(d.contractAddress).toBeNull();
    expect(d.network).toBe(NETWORK);
  });

  it('still refuses a missing proof server when no record is there either', () => {
    expect(() => resolveDeployment({ ...good, record: null, proverUrl: undefined })).toThrow(
      /no proof server is configured/
    );
  });

  // RED WHEN the record's network is not compared: another chain's contract would be read as this one's.
  it('refuses a record written for another network, and names both', () => {
    expect(() =>
      resolveDeployment({
        ...good,
        record: { network: 'preview', contractAddress: 'bcb61fef' }
      })
    ).toThrow(new RegExp(`written for "preview".*signs people in on "${NETWORK}"`, 's'));
  });

  /*
   * RED WHEN: the empty-address check weakens to a truthiness test that accepts
   * a blank string, or the field is defaulted anywhere.
   */
  it('refuses a record with no contract address', () => {
    expect(() => resolveDeployment({ ...good, record: { network: NETWORK } })).toThrow(/carries no contract address/);
  });

  it('refuses a record whose address is blank rather than absent', () => {
    expect(() =>
      resolveDeployment({
        ...good,
        record: { network: NETWORK, contractAddress: '   ' }
      })
    ).toThrow(/carries no contract address/);
  });

  /*
   * RED WHEN: `endpoints` acquires a fallback. A guessed indexer is a product
   * reading a chain nobody chose.
   */
  it('refuses a network with no endpoints rather than guessing one', () => {
    expect(() => resolveDeployment({ ...good, endpoints: undefined })).toThrow(
      `no indexer and node are known for "${NETWORK}"`
    );
  });

  // RED WHEN proverUrl gets a default, such as a local port: the default is meant to be absent.
  it('refuses a missing proof server rather than defaulting to a local port', () => {
    expect(() => resolveDeployment({ ...good, proverUrl: undefined })).toThrow(
      /no proof server is configured, and there is deliberately no default/
    );
    expect(() => resolveDeployment({ ...good, proverUrl: '' })).toThrow(/deliberately no default/);
  });

  // RED WHEN resolveDeployment answers with values of its own rather than the ones it was given.
  it('carries the values it was given rather than values of its own', () => {
    const d = resolveDeployment({
      ...good,
      record: { network: NETWORK, contractAddress: 'aaaa0000' },
      proverUrl: 'http://prover.elsewhere:7777'
    });
    expect(d.contractAddress).toBe('aaaa0000');
    expect(d.proverUrl).toBe('http://prover.elsewhere:7777');
  });

  /*
   * RED WHEN either path the reader supplies is changed, or the two are made equal; both sides are built from the
   * one unresolved root, as a resolved temp folder on macOS differs from the one asked for.
   */
  it('the reader points at contracts/managed and contracts/managed-vault', () => {
    const root = mkdtempSync(join(tmpdir(), 'mn-s116-deploy-'));
    mkdirSync(storeDir(root, NETWORK), { recursive: true });
    writeFileSync(
      deploymentRecordPath(root, NETWORK),
      JSON.stringify({ network: NETWORK, contractAddress: 'bcb61fef' })
    );

    const d = deployment(root, {
      MIDNIGHT_NETWORK_ID: NETWORK,
      MIDNIGHT_PROVER_URL: 'http://prover.invalid:1'
    } as NodeJS.ProcessEnv);

    expect(d.zkConfigPath).toBe(join(root, 'contracts', 'managed'));
    expect(d.vaultZkConfigPath).toBe(join(root, 'contracts', 'managed-vault'));
  });
});
