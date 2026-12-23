import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { LedgerTransaction } from '@midnightntwrk/midnight-js-types';
import { schnorr } from '@noble/curves/secp256k1.js';
import { describe, expect, it } from 'vitest';

import { type HeldStateDeps, heldStateFromTheStart } from './held-from-the-start.js';
import { NO_KEY_FILES } from './no-key-files.test-support.js';

const holder = { tag: 'schnorr', value: Buffer.from(schnorr.getPublicKey(new Uint8Array(32).fill(7))).toString('hex') };
const asked: string[] = [];

/** A deploy builder whose reading of the transaction carries `coins`, and whose sealed deploy carries none. */
const builderReading = (coins?: L.UnprovenOffer): HeldStateDeps['contracts'] => ({
  buildDeploy: async (_zk, _coin, _asked, _enc, network) => {
    asked.push(network);
    return {
      public: { contractAddress: 'ab'.repeat(32), initialContractState: new runtime.ContractState() },
      private: {
        unprovenTx: LedgerTransaction.seal('v9', 'Unproven', L.Transaction.fromParts('undeployed')),
        transaction: L.Transaction.fromParts('undeployed', coins),
        newCoins: []
      }
    };
  }
});

const depsOver = (contracts: HeldStateDeps['contracts']): HeldStateDeps => ({
  ledger: L,
  runtimeState: runtime.ContractState,
  contracts,
  network: 'undeployed'
});
const input = {
  compiled: null,
  zkConfig: NO_KEY_FILES,
  args: [],
  circuits: [],
  holders: { committee: [holder], threshold: 1 }
};

const aCoinMade = (): L.UnprovenOffer => {
  const coin = L.createShieldedCoinInfo(L.sampleRawTokenType(), 1n);
  const output = L.ZswapOutput.newContractOwned(coin, 0, L.sampleContractAddress());
  return L.ZswapOffer.fromOutput(output, coin.type, coin.value);
};

describe('A CONTRACT HELD FROM ITS FIRST TRANSACTION, FROM WHAT ITS DEPLOY BUILDER READS', () => {
  it('is built for the network it is asked for, and held by the holders given, at counter 0', async () => {
    asked.length = 0;
    const state = await heldStateFromTheStart(depsOver(builderReading()), input);
    /* RED WHEN: the deploy is built without the network it is for. */
    expect(asked).toEqual(['undeployed']);
    const authority = state.maintenanceAuthority;
    /* RED WHEN: the state is not held by the holders given, from its first transaction. */
    expect(authority.committee).toHaveLength(1);
    expect(authority.threshold).toBe(1);
    expect(authority.counter).toBe(0n);
  });

  it("refuses a constructor that made a coin, read from the ledger's reading of the deploy and not from its sealed copy", async () => {
    /* RED WHEN: the coins are looked for on the sealed deploy, which carries no offers to read, so a deploy making
     * a coin is built into a contract held from the start. */
    await expect(heldStateFromTheStart(depsOver(builderReading(aCoinMade())), input)).rejects.toThrow(
      /constructor made coins/u
    );
  });

  it('refuses a holder whose key is of a kind no wallet derives, before anything is built', async () => {
    asked.length = 0;
    const unknown = { committee: [{ ...holder, tag: 'ed25519' }], threshold: 1 };
    /* RED WHEN: the holders reach the assembly without the product's rule for a committee key, or a kind goes unread. */
    await expect(heldStateFromTheStart(depsOver(builderReading()), { ...input, holders: unknown })).rejects.toThrow(
      /malformed-committee-key/u
    );
    expect(asked).toEqual([]);
  });
});
