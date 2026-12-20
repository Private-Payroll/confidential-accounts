/** An ask naming a network this product does not run on, or a handover signed with a key of a kind the chain does not
 * sign with, is refused by name before anything is built or proved. */
import * as L from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import { workerDepsWith } from '../../../src/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { buildCommitteeHandover } from './vault-builder.js';
import { answerVaultAsk } from './vault-worker-entry.js';

const VAULT = 'cd'.repeat(32);
const KEY = 'ab'.repeat(32);

describe('an ask the chain could not take', () => {
  it('NAMING A NETWORK THIS PRODUCT DOES NOT RUN ON, IS REFUSED BEFORE THE CALL IS BUILT', async () => {
    const asked: string[] = [];
    const worker = workerDepsWith({
      contracts: {
        buildDeploy: async () => {
          throw new Error('no deploy here');
        },
        buildCall: async (_zk, call) => {
          asked.push(call.circuitId);
          throw new Error('the call was built');
        }
      }
    });
    /* RED WHEN: the worker builds with whatever network the ask names. */
    await expect(
      answerVaultAsk(async () => worker, {
        id: 1,
        network: 'nowhere',
        ask: 'deposit',
        vault: VAULT,
        account: 'ef'.repeat(32),
        coin: { nonce: 'c1'.repeat(32), token: KEY, value: '5' },
        sender: '1',
        reference: '',
        chain: {
          blockHash: '99'.repeat(32),
          vaultState: 'AQ==',
          zswapState: 'Ag==',
          parameters: 'Aw==',
          accountState: 'BA=='
        }
      })
    ).rejects.toThrow(/"nowhere" is not a network this product runs on/u);
    expect(asked).toEqual([]);
  });

  it('SIGNED WITH A KEY OF A KIND THE CHAIN DOES NOT SIGN WITH, IS REFUSED BEFORE IT IS PROVED', async () => {
    const proved: unknown[] = [];
    const deps = {
      ...workerDepsWith({
        prove: async (unproven) => {
          proved.push(unproven);
          return { serialize: () => new Uint8Array([1]) };
        }
      }),
      network: 'undeployed' as const
    };
    const input = { vault: VAULT, counter: 0n, to: { committee: [{ tag: 'schnorr', value: KEY }], threshold: 1 } };
    /* RED WHEN: the key's kind reaches the ledger unread, which refuses it in words a signer cannot act on. */
    await expect(
      buildCommitteeHandover(deps, { ...input, temporaryKey: { tag: 'other', value: KEY } })
    ).rejects.toThrow(/this key is not of a kind the chain signs with, so nothing was built/u);
    expect(proved).toEqual([]);
    const key = L.sampleSigningKey('schnorr');
    await buildCommitteeHandover(deps, { ...input, temporaryKey: { tag: key.tag, value: key.value } });
    expect(proved, 'the control: a schnorr key is signed with and proved').toHaveLength(1);
  });
});
