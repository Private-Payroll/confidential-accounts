/** The deployment's facts refuse rather than guess: each refusal is reached by handing in a value, not a disk. */
import { join } from 'node:path';

import { NETWORK } from 'midnight-identity/network';
import { describe, expect, it } from 'vitest';

import { deploymentRecordPath, resolveDeployment, storeDir } from './deployment.js';

const ENDPOINTS = {
  indexerUrl: 'https://indexer.example/api/v4/graphql',
  indexerWsUrl: 'wss://indexer.example/api/v4/graphql/ws'
};

const good = {
  network: NETWORK,
  record: { network: NETWORK, contractAddress: 'bcb61fef' },
  recordPath: `/somewhere/.midnight/${NETWORK}-contract.json`,
  endpoints: ENDPOINTS,
  stateRoot: '/somewhere'
};

describe('a deployment resolves from one place or it refuses', () => {
  it('resolves when every fact has its one home', () => {
    const d = resolveDeployment(good);
    expect(d.contractAddress).toBe('bcb61fef');
    expect(d.network).toBe(NETWORK);
    expect(d.indexerUrl).toBe(ENDPOINTS.indexerUrl);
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

  it('the sealed root names the network', () => {
    const compiled = resolveDeployment(good);
    const preview = resolveDeployment({
      ...good,
      network: 'preview',
      record: { network: 'preview', contractAddress: 'bcb61fef' }
    });
    expect(compiled.sealedStateRoot).not.toBe(preview.sealedStateRoot);
    expect(compiled.sealedStateRoot).toContain(NETWORK);
    expect(preview.sealedStateRoot).toContain('preview');
  });

  // RED WHEN a missing record is refused, or read as present: this service deploys none, so a new network has none.
  it('resolves with no address when no deployment has been recorded', () => {
    const d = resolveDeployment({ ...good, record: null });
    expect(d.contractAddress).toBeNull();
    expect(d.network).toBe(NETWORK);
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
    expect(() => resolveDeployment({ ...good, endpoints: undefined })).toThrow(`no indexer is known for "${NETWORK}"`);
  });

  // RED WHEN resolveDeployment answers with values of its own rather than the ones it was given.
  it('carries the values it was given rather than values of its own', () => {
    const d = resolveDeployment({
      ...good,
      record: { network: NETWORK, contractAddress: 'aaaa0000' }
    });
    expect(d.contractAddress).toBe('aaaa0000');
  });
});
