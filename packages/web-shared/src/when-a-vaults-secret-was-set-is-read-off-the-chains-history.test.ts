/** When a vault's secret was set, read off the chain's history: the vault step that first holds the commitment and the
 * account's removal count in an earlier block; states stand in as plain objects keyed by their first byte. */
import type { Proposal } from 'vaults-contracts/account';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';
import { aProposalRecord } from 'vaults-core/testing/a-proposal-record.js';
import { describe, expect, it } from 'vitest';

import { removalsWhenTheSecretWasSet } from './secret-set-on-the-chain.js';
import { anAccountLedger } from './testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import {
  removedSinceSet,
  seatsWithNoCopyOnTheChain,
  secretMustChange,
  secretOwedOnTheChain
} from './who-holds-the-vaults-secret.js';

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const FIRST = bytes(1);
const SECOND = bytes(2);

/** One step of a history; its state's first byte names which stand-in state it is. */
const step = (tx: string, height: number, state: number, succeeded = true): ContractHistoryEntry => ({
  kind: 'call',
  transaction: tx,
  state: Uint8Array.of(state),
  block: { height, at: height },
  succeeded
});
const vaults: Record<number, Uint8Array> = { 1: FIRST, 2: SECOND, 3: SECOND };
/** Each account state's removal count, and the proposals still held in it, by id and the count each was raised at. */
const accounts: Record<number, { count: number; held: [number, number][] }> = {
  10: { count: 1, held: [] },
  11: { count: 2, held: [] },
  12: { count: 3, held: [] },
  13: { count: 4, held: [] },
  /* A run raised at a count of 1, a removal, then the block that set the secret closes the run. */
  20: { count: 2, held: [[7, 1]] },
  21: { count: 2, held: [] }
};
const read = {
  vault: (s: Uint8Array) => ({ nonceCommitment: vaults[s[0]!]! }),
  account: (s: Uint8Array) => {
    const a = accounts[s[0]!]!;
    const held = a.held.map(([id, r]): [Uint8Array, Proposal] => [bytes(id), aProposalRecord({ removals: BigInt(r) })]);
    return anAccountLedger({
      proposals: { [Symbol.iterator]: () => held[Symbol.iterator]() },
      removals: BigInt(a.count)
    });
  }
};

describe("when a vault's secret was set, read off the chain's history", () => {
  it("IS THE ACCOUNT'S COUNT IN ITS LAST STEP BEFORE THE SETTING BLOCK, WHATEVER TRANSACTION EACH STEP CARRIES", () => {
    const removals = removalsWhenTheSecretWasSet(
      read,
      {
        /* The setting's own transaction succeeded only in part: its block holds the secret all the same. */
        vault: [step('a', 1, 1), step('x', 5, 2, false), step('b', 6, 2), step('c', 9, 3)],
        account: [step('p', 2, 10), step('q', 4, 11), step('r', 5, 13), step('other', 6, 12)]
      },
      hex(SECOND)
    );
    expect(
      removals,
      'RED WHEN: the setting is looked for only in transactions that succeeded in full, so a signer removed since counts as gone before it'
    ).toBe(2);
  });

  it('IS LOWERED TO THE COUNT THE RUN CLOSED IN THE SETTING BLOCK WAS RAISED AT, SO A SIGNER REMOVED BETWEEN ITS RAISE AND ITS SETTING COUNTS', () => {
    const removals = removalsWhenTheSecretWasSet(
      read,
      {
        vault: [step('a', 1, 1), step('b', 6, 2)],
        account: [step('p', 2, 10), step('removed', 4, 20), step('another hash', 6, 21)]
      },
      hex(SECOND)
    );
    expect(removals, "RED WHEN: a removal between a run's raise and its setting is read as before the secret").toBe(1);
  });

  it('A RUN RAISED AT ONE REMOVAL, SET AFTER A SECOND, OWES A NEW SECRET THOUGH NO REMOVAL CAME AFTER THE SETTING', async () => {
    const steps = {
      vault: [step('a', 1, 1), step('b', 6, 2)],
      account: [step('p', 2, 10), step('removed', 4, 20), step('set', 6, 21)]
    };
    const must = await secretMustChange({
      opened: { removals: 2 },
      chainRemovals: 2,
      set: async () => removalsWhenTheSecretWasSet(read, steps, hex(SECOND)),
      uncopied: async () => []
    });
    expect(
      must,
      "RED WHEN: the signer removed between the run's raise and its setting is left holding the secret deposits are made under"
    ).toEqual({ why: 'removed-since-it-was-set' });
  });

  it("REFUSES WHEN THE ACCOUNT'S HISTORY SHOWS NO STEP IN THE SETTING BLOCK, NAMING THE WALLET'S INDEXER", () => {
    expect(
      () =>
        removalsWhenTheSecretWasSet(
          read,
          {
            vault: [step('a', 1, 1), step('b', 6, 2)],
            account: [step('p', 2, 10), step('removed', 4, 20)]
          },
          hex(SECOND)
        ),
      "RED WHEN: a removal between a run's raise and its setting can be missed because the setting block was not read"
    ).toThrow(/indexer your wallet names.*Try again/u);
  });

  it("REFUSES WHEN THE ACCOUNT'S HISTORY DOES NOT REACH BACK BEFORE THE SETTING BLOCK", () => {
    expect(
      () =>
        removalsWhenTheSecretWasSet(
          read,
          { vault: [step('a', 1, 1), step('b', 6, 2)], account: [step('p', 6, 10)] },
          hex(SECOND)
        ),
      'RED WHEN: a count is guessed for a secret whose account history starts at or after it'
    ).toThrow(/does not reach back/);
  });

  it("REFUSES WHEN THE VAULT'S HISTORY DOES NOT YET SHOW THE SECRET SET", () => {
    expect(
      () => removalsWhenTheSecretWasSet(read, { vault: [step('a', 1, 1)], account: [step('p', 2, 10)] }, hex(SECOND)),
      'RED WHEN: a history that has not caught up is answered as a set point'
    ).toThrow(/does not yet show/);
  });
});

describe("whether the chain has counted a removal since a vault's secret was set", () => {
  it('a removal counted after the secret was set owes the vault a new secret', async () => {
    expect(
      await removedSinceSet(2, async () => 1),
      "RED WHEN: a signer removed after the vault's secret was set is not counted as able to open it"
    ).toBe(true);
  });

  it('no removal since the secret was set owes nothing, and a chain that counted no removal never asks its history', async () => {
    let asked = 0;
    expect(await removedSinceSet(2, async () => 2)).toBe(false);
    expect(
      await removedSinceSet(0, async () => {
        asked += 1;
        return 0;
      })
    ).toBe(false);
    expect(asked, "RED WHEN: a company that never removed a signer has the chain's history read for every vault").toBe(
      0
    );
  });
});

describe("why a vault's secret must change, the chain's part read alone and inside the device's rule", () => {
  const ADA = 'ad'.repeat(32) as Hex;
  const CY = 'c1'.repeat(32) as Hex;

  it('the chain alone owes a new secret after a removal first, then for a seat with no copy, else nothing', async () => {
    const owedAt = (removals: number, uncopied: readonly string[]) =>
      secretOwedOnTheChain({ chainRemovals: removals, set: async () => 1, uncopied: async () => uncopied });
    expect(await owedAt(2, [CY]), 'RED WHEN: a seat with no copy hides the removal the wallet answers first').toEqual({
      why: 'removed-since-it-was-set'
    });
    expect(await owedAt(1, [CY]), 'RED WHEN: a seat with no copy on the chain is not owed a new secret').toEqual({
      why: 'a-seat-holds-no-copy'
    });
    expect(await owedAt(1, [])).toBeNull();
  });

  it("the device's rule answers a record behind the chain's count before a seat with no copy, and reads no copy for it", async () => {
    let copiesRead = 0;
    const must = await secretMustChange({
      opened: { removals: 0 },
      chainRemovals: 1,
      set: async () => 1,
      uncopied: async () => {
        copiesRead += 1;
        return [CY];
      }
    });
    expect(must, 'RED WHEN: a new run is raised where filing the record again at the count is owed').toEqual({
      why: 'behind-the-chain'
    });
    expect(copiesRead, 'RED WHEN: the copies on the chain are read where the answer does not need them').toBe(0);
  });

  it('names each reader the chain holds no copy for, asking for the copies as written', async () => {
    const asked: string[] = [];
    const none = await seatsWithNoCopyOnTheChain(
      async ({ reader, of }) => {
        asked.push(of);
        return { commitment: null, parts: reader === ADA ? ['sealed'] : null };
      },
      'a0'.repeat(32) as Hex,
      'state',
      [ADA, CY]
    );
    expect(none, 'RED WHEN: a reader whose copy is on the chain is named, or one without a copy is not').toEqual([CY]);
    expect(asked, "RED WHEN: a copy is read off the secret's commitment rather than the copies written").toEqual([
      'copies-written',
      'copies-written'
    ]);
  });
});
