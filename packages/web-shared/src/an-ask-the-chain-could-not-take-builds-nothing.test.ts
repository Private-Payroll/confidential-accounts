/** An ask naming a network this product does not run on, or a key of a kind the chain
 * does not sign with, is refused by name before anything is built or proved. */
import { describe, expect, it } from 'vitest';

import { workerDepsWith } from './testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { ledgerSigningKey } from './vault-builder.js';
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

  it('CARRYING A KEY OR A SIGNATURE OF A KIND THE CHAIN DOES NOT SIGN WITH, IS REFUSED BEFORE THE LEDGER READS IT', () => {
    /* RED WHEN: the kind reaches the ledger unread, which refuses it in words a signer cannot act on. */
    expect(() => ledgerSigningKey({ tag: 'other', value: KEY })).toThrow(
      /this key is not of a kind the chain signs with, so nothing was built/u
    );
    expect(ledgerSigningKey({ tag: 'schnorr', value: KEY })).toEqual({ tag: 'schnorr', value: KEY });
  });
});
