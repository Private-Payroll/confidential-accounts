/* Every removal of a seat the account carried, read in the page's worker from the call that wrote the seat's retirement
 * mark, with the anchored head and seat bar at the end of the block that raised it. */
import * as runtime from '@midnight-ntwrk/compact-runtime';
import type { ContractHistory, ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';
import { answeredTo, workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { answerVaultAsk } from 'vaults-web-shared/vault-worker-entry.js';
import { describe, expect, it } from 'vitest';

import { ledgerReading, readUnproven } from './a-ledger-reading-unproven-transactions.js';
import {
  AccountSimulator,
  type Change,
  change,
  privateStateFor,
  removalPayloadFor,
  transactionOfCalls
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);
const D = privateStateFor(4);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v4/graphql',
  indexerWsUri: 'wss://indexer.example/api/v4/graphql/ws'
};
const unprovenLedger = ledgerReading((_form, raw) => readUnproven(raw));

/** The account's history as the indexer serves it: every step of a block carries the state after the whole block. */
const historyOf = (sim: AccountSimulator) => {
  const steps: ContractHistoryEntry[] = [];
  let pending: { readonly entryPoint: string; readonly raw?: Uint8Array }[] = [];
  const stateOf = (): Uint8Array => {
    const state = sim.contractStateForCall;
    if (!(state instanceof runtime.ContractState)) throw new Error("the simulator's account holds no contract state");
    return state.serialize();
  };
  steps.push({
    kind: 'deploy',
    transaction: '00'.repeat(32),
    state: stateOf(),
    block: { height: 10, at: 1_800_000_000_010 },
    succeeded: true
  });
  return {
    /** The call the simulator just ran, in a transaction of its own carrying its bytes. */
    ran: (entryPoint: string) =>
      pending.push({ entryPoint, raw: transactionOfCalls([{ call: sim.lastCall, entryPoint }]) }),
    /** Calls made through the simulator's own steps, named only: none of them retires a seat. */
    named: (entryPoint: string) => pending.push({ entryPoint }),
    block: (height: number) => {
      const state = stateOf();
      pending.forEach((t, i) =>
        steps.push({
          kind: 'call',
          transaction: `${height}${i}`.padStart(64, '0'),
          entryPoint: t.entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true,
          ...(t.raw === undefined ? {} : { raw: t.raw })
        })
      );
      pending = [];
    },
    history: (): ContractHistory => ({ latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] })
  };
};

const removalsRead = (history: ContractHistory, account: string, indexer = INDEXER) =>
  answerVaultAsk(async () => workerDepsWith({ ledger: unprovenLedger, historyAt: () => history }), {
    id: 1,
    network: 'undeployed',
    ask: 'anchors-on-chain',
    account,
    indexer
  }).then((answer) => answeredTo(answer, 'anchors-on-chain').removals);

const roundRead = (history: ContractHistory, account: string, chainId: string) =>
  answerVaultAsk(async () => workerDepsWith({ ledger: unprovenLedger, historyAt: () => history }), {
    id: 1,
    network: 'undeployed',
    ask: 'rounds-on-chain',
    account,
    indexer: INDEXER,
    chainIds: [chainId]
  }).then((answer) => answeredTo(answer, 'rounds-on-chain').rounds[chainId]);

describe('EVERY REMOVAL OF A SEAT IS READ FROM THE CALL THAT CARRIED IT', () => {
  it('A SEAT REMOVED, SEATED AGAIN AND REMOVED AGAIN UNDER THE SAME RETIREMENT READS TWO REMOVALS, EACH AT THE HEAD AND SEAT BAR OF THE BLOCK THAT LAST RAISED IT', async () => {
    const sim = await AccountSimulator.liveAccount([A, B, C, D], 2n);
    sim.at(1_800_000_000);
    const h = historyOf(sim);
    const anchorBy = async (who: typeof A, fill: number) => {
      await sim.as(who).anchor(sim.raiseHead(), new Uint8Array(32).fill(fill));
      h.ran('anchor');
      return hex(sim.raiseHead());
    };
    const raised = async (c: Change) => {
      await sim.as(sim.applying(A, c)).propose(removalPayloadFor(sim.leafOf(D)));
      h.ran('propose');
      return sim.proposalId(removalPayloadFor(sim.leafOf(D)), c.salt);
    };
    await anchorBy(A, 1);
    h.block(11);
    const first = change(0n, 901);
    const firstId = await raised(first);
    const atFirstRaise = await anchorBy(B, 2);
    h.block(12);
    await sim.as(B).approve(firstId);
    h.ran('approve');
    await anchorBy(C, 3);
    h.block(13);
    await sim.as(sim.applying(A, first)).removeSigner(sim.leafOf(D), firstId);
    h.ran('removeSignerAndSetThreshold');
    h.block(14);
    await sim.seatSigner(D, [A, B], 911);
    h.named('seatInvited');
    h.block(15);
    await sim.raiseThreshold(3n, [A, B], 921);
    h.named('setThreshold');
    h.block(16);
    /* Raised, withdrawn and raised again under the same identity: the raise that counts is the one the carry closed. */
    const second = change(0n, 931);
    const secondId = await raised(second);
    h.block(17);
    await sim.as(sim.applying(A, second)).cancel(secondId);
    h.ran('cancel');
    await anchorBy(B, 4);
    h.block(18);
    expect(await raised(second)).toEqual(secondId);
    const atSecondRaise = await anchorBy(C, 5);
    h.block(19);
    await sim.as(B).approve(secondId);
    h.ran('approve');
    await sim.as(C).approve(secondId);
    h.ran('approve');
    h.block(20);
    await sim.as(sim.applying(A, second)).removeSigner(sim.leafOf(D), secondId);
    h.ran('removeSignerAndSetThreshold');
    h.block(21);

    const read = await removalsRead(h.history(), sim.address);
    /* RED WHEN: a removal is read from a change in the account's state, so the second, writing the same mark, is not seen. */
    expect(read[hex(sim.leafOf(D))]?.length).toBe(2);
    /* RED WHEN: the head is the one the raise passed, or the newest, or is read at the proposal's first raise and not the one the carry closed. */
    expect(read[hex(sim.leafOf(D))]).toEqual([
      { proposal: hex(firstId), head: atFirstRaise, seatBar: 2 },
      { proposal: hex(secondId), head: atSecondRaise, seatBar: 3 }
    ]);
    /* RED WHEN: a seat the account never removed is read with a removal. */
    expect(Object.keys(read)).toEqual([hex(sim.leafOf(D))]);
    /* RED WHEN: a removal's round is read at the head its raiser passed, or not at the block that last raised it. */
    expect((await roundRead(h.history(), sim.address, hex(secondId)))?.atRaise).toEqual({
      head: atSecondRaise,
      seatBar: 3
    });
  });

  it('A CARRYING CALL WHOSE TRANSACTION IS NOT SERVED WITH IT IS NEVER READ AS NO REMOVAL', async () => {
    const sim = await AccountSimulator.liveAccount([A, B, C], 2n);
    sim.at(1_800_000_000);
    const h = historyOf(sim);
    const c = change(0n, 941);
    await sim.as(sim.applying(A, c)).propose(removalPayloadFor(sim.leafOf(C)));
    const id = sim.proposalId(removalPayloadFor(sim.leafOf(C)), c.salt);
    await sim.as(B).approve(id);
    h.named('approve');
    h.block(11);
    await sim.as(sim.applying(A, c)).removeSigner(sim.leafOf(C), id);
    h.named('removeSignerAndSetThreshold');
    h.block(12);
    /* RED WHEN: a carry with no bytes to read is passed over, so the seat reads as never removed. */
    await expect(removalsRead(h.history(), sim.address)).rejects.toThrow(
      /a carrying call's transaction was not served with it/u
    );
  });
});
