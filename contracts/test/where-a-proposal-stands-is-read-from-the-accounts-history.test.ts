/* Where each of a company's proposals stands, read in the page's worker from its account's own history, never from the
 * company's service; a run charged to its period, which no circuit here reaches, by the reader over a view of the test's. */
import * as runtime from '@midnight-ntwrk/compact-runtime';
import { roundsOnChainIn } from 'vaults-core/midnight/account-rounds-read.js';
import type { ContractHistory, ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';
import { payoutLeafOf, sumTreeOfLeaves } from 'vaults-core/midnight/payout-tree.js';
import { vouchedFreshOf } from 'vaults-core/midnight/record-tree.js';
import { NO_LEG } from 'vaults-core/midnight/spending-policy-record.js';
import { adoptionRoundOf } from 'vaults-core/midnight/vault-start.js';
import { aProposalRecord } from 'vaults-core/testing/a-proposal-record.js';
import type { GovernedCallDeps } from 'vaults-web-shared/governed-call-builder.js';
import { vouchedRunIdentityOf, vouchingRunsIn } from 'vaults-web-shared/governed-call-builder.js';
import { standingOnChainHere } from 'vaults-web-shared/run-rebuilt-here.js';
import { answeredTo, workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { anAccountLedger } from 'vaults-web-shared/testing/an-account-ledger-answering-only-what-a-test-hands-it.js';
import { aVault } from 'vaults-web-shared/vault-on-chain-here.test-support.js';
import { answerVaultAsk } from 'vaults-web-shared/vault-worker-entry.js';
import { describe, expect, it } from 'vitest';

import { ProposalKind, pureCircuits } from '../managed/contract/index.js';
import { ledgerReading, readUnproven } from './a-ledger-reading-unproven-transactions.js';
import {
  AccountSimulator,
  change,
  invitePayloadFor,
  privateStateFor,
  rootOfTestLeaves,
  TEST_AMOUNT,
  TEST_TOKEN_BYTES,
  transactionOfCalls
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const NO_RUN_STATE = {
  placedBy: new Uint8Array(32),
  releaseNeeded: 0n,
  releaseApprovals: 0n,
  releaseRemovals: 0n,
  charged: false
};
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v4/graphql',
  indexerWsUri: 'wss://indexer.example/api/v4/graphql/ws'
};
const stateOf = (sim: AccountSimulator): Uint8Array => {
  const state = sim.contractStateForCall;
  if (!(state instanceof runtime.ContractState)) throw new Error("the simulator's account holds no contract state");
  return state.serialize();
};
/** What the account's rounds are read with. */
type ReadsOfRounds = Parameters<typeof roundsOnChainIn>[0];

const roundsAsked = (
  history: ContractHistory,
  chainIds: readonly string[],
  seat?: { readonly account: string; readonly signingSecret: string }
) =>
  answerVaultAsk(
    async () =>
      workerDepsWith({
        historyAt: (indexer: typeof INDEXER) => {
          expect(indexer).toEqual(INDEXER);
          return history;
        }
      }),
    {
      id: 1,
      network: 'undeployed',
      ask: 'rounds-on-chain',
      account: seat?.account ?? 'ad'.repeat(32),
      indexer: INDEXER,
      chainIds,
      ...(seat === undefined ? {} : { seat: seat.signingSecret })
    }
  ).then((answer) => answeredTo(answer, 'rounds-on-chain').rounds);

const formsAsked: string[][] = [];
const unprovenLedger = ledgerReading((form, raw) => {
  formsAsked.push(form);
  return readUnproven(raw);
});

/** A governance proposal `by` raises, with the salt `seed` picks: its payload, the device carrying its salt, and its identity. */
const aChange = (sim: AccountSimulator, by: typeof A, n: number, seed: number) => {
  const c = change(0n, seed);
  const payload = invitePayloadFor(privateStateFor(n));
  return {
    payload,
    by: sim.applying(by, c),
    id: sim.proposalId(payload, c.salt),
    invitee: sim.invited(privateStateFor(n), c)
  };
};

describe("WHERE A PROPOSAL STANDS, READ FROM THE ACCOUNT'S HISTORY IN THE WORKER", () => {
  it("OPEN WITH THE CHAIN'S COUNT, WITHDRAWN BY THE CALL THAT CLOSED IT, OR NEVER HELD; RAISED AT ITS BLOCK'S TIME BY ITS ONE PROPOSE CALL", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const steps: ContractHistoryEntry[] = [];
    /* Every step of one block carries the state after the whole block, as the indexer serves it. */
    const block = (height: number, calls: readonly (readonly [string, string])[]) => {
      const state = stateOf(sim);
      for (const [entryPoint, tx] of calls)
        steps.push({
          kind: 'call',
          transaction: tx,
          entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true
        });
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 1_800_000_000_010 },
      succeeded: true
    });
    const kept = aChange(sim, A, 3, 711);
    const withdrawn = aChange(sim, A, 4, 712);
    const never = aChange(sim, A, 5, 713);
    const twice = aChange(sim, B, 6, 714);
    await sim.as(kept.by).propose(kept.payload);
    block(11, [['propose', '11'.repeat(32)]]);
    await sim.as(B).approve(kept.id);
    await sim.as(withdrawn.by).propose(withdrawn.payload);
    block(12, [
      ['approve', '12'.repeat(32)],
      ['propose', '13'.repeat(32)]
    ]);
    await sim.as(withdrawn.by).cancel(withdrawn.id);
    await sim.as(twice.by).propose(twice.payload);
    block(13, [
      ['cancel', '14'.repeat(32)],
      ['propose', '15'.repeat(32)],
      ['propose', '16'.repeat(32)]
    ]);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    const r = await roundsAsked(
      history,
      [kept.id, withdrawn.id, never.id, twice.id].map((id) => hex(id).toUpperCase())
    );
    /* RED WHEN: a proposal the account holds is read with a count other than the account's, or raised at another block or by another call. */
    expect(r[hex(kept.id)]).toEqual({
      held: 'open',
      approvals: 2,
      raisedAt: 1_800_000_000_011,
      txRef: '11'.repeat(32),
      needed: 2,
      atRaise: { head: '00'.repeat(32), seatBar: 2 }
    });
    /* RED WHEN: a proposal the account held and no longer holds reads as open, or as closed by anything but the calls of the block that closed it. */
    /* RED WHEN: a closed proposal loses the count and the bar it stood at when it closed: its raiser's approval, of the two it needed. */
    expect(r[hex(withdrawn.id)]).toEqual({
      held: 'closed',
      approvals: 1,
      needed: 2,
      raisedAt: 1_800_000_000_012,
      txRef: '13'.repeat(32),
      closedBy: ['cancel', 'propose'],
      atRaise: { head: '00'.repeat(32), seatBar: 2 }
    });
    /* RED WHEN: a proposal the account never held is given a time or a call it was raised by. */
    expect(r[hex(never.id)]).toEqual({ held: 'never', approvals: 0 });
    /* RED WHEN: one of two propose calls in a block is named as the call that raised it - a state is the whole block's. */
    expect(r[hex(twice.id)]).toEqual({
      held: 'open',
      approvals: 1,
      raisedAt: 1_800_000_000_013,
      needed: 2,
      atRaise: { head: '00'.repeat(32), seatBar: 2 }
    });
  });

  it('A CHANGE IS READ AT THE ANCHORED HEAD AT THE END OF THE BLOCK THAT RAISED IT, WHATEVER OLDER HEAD ITS RAISE PASSED', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const steps: ContractHistoryEntry[] = [];
    const block = (height: number, calls: readonly string[]) => {
      const state = stateOf(sim);
      calls.forEach((entryPoint, i) =>
        steps.push({
          kind: 'call',
          transaction: `${height}${i}`.repeat(16),
          entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true
        })
      );
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 10 },
      succeeded: true
    });
    await sim.as(A).anchor(sim.raiseHead(), new Uint8Array(32).fill(1));
    block(11, ['anchor']);
    /* Raised over the first head, landing in the block after B's anchor: the head it passed is no longer the newest. */
    const raised = aChange(sim, A, 3, 721);
    await sim.as(raised.by).propose(raised.payload);
    await sim.as(B).anchor(sim.raiseHead(), new Uint8Array(32).fill(2));
    const second = hex(sim.raiseHead());
    block(12, ['propose', 'anchor']);
    await sim.as(A).anchor(sim.raiseHead(), new Uint8Array(32).fill(3));
    block(13, ['anchor']);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    const r = (await roundsAsked(history, [hex(raised.id)]))[hex(raised.id)]!;
    /* RED WHEN: the head at the raise is the one the raise passed, or one anchored after the raise's block. */
    expect(r.atRaise).toEqual({ head: second, seatBar: 2 });
  });

  it("WITH A SEAT, EACH SAYS WHETHER THAT SEAT'S APPROVAL IS ON THE CHAIN, MADE WITH THE ACCOUNT'S OWN DERIVATION OVER THIS ACCOUNT", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const steps: ContractHistoryEntry[] = [];
    const block = (height: number, calls: readonly (readonly [string, string])[]) => {
      const state = stateOf(sim);
      for (const [entryPoint, tx] of calls)
        steps.push({
          kind: 'call',
          transaction: tx,
          entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true
        });
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 1_800_000_000_010 },
      succeeded: true
    });
    const byA = aChange(sim, A, 3, 721);
    const byB = aChange(sim, B, 4, 722);
    const never = aChange(sim, A, 5, 723);
    await sim.as(byA.by).propose(byA.payload);
    await sim.as(byB.by).propose(byB.payload);
    block(11, [
      ['propose', '11'.repeat(32)],
      ['propose', '12'.repeat(32)]
    ]);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    const ids = [byA.id, byB.id, never.id].map(hex);
    const account = hex(sim.selfBytes());
    const asA = await roundsAsked(history, ids, { account, signingSecret: hex(A.secretKey) });
    /* RED WHEN: a raise counted as its raiser's approval is not read as that seat's - the raiser is then asked to approve again. */
    expect(asA[hex(byA.id)]!.approvedHere).toBe(true);
    /* RED WHEN: another seat's approval is read as this one's - this seat then never approves. */
    expect(asA[hex(byB.id)]!.approvedHere).toBe(false);
    expect(asA[hex(never.id)]).toEqual({ held: 'never', approvals: 0, approvedHere: false });
    await sim.as(B).approve(byA.id);
    block(12, [['approve', '13'.repeat(32)]]);
    const asB = await roundsAsked(history, ids, { account, signingSecret: hex(B.secretKey) });
    /* RED WHEN: an approval landing is not read as the seat that sent it. */
    expect([asB[hex(byA.id)]!.approvedHere, asB[hex(byB.id)]!.approvedHere]).toEqual([true, true]);
    const elsewhere = await roundsAsked(history, ids, { account: 'ad'.repeat(32), signingSecret: hex(A.secretKey) });
    /* RED WHEN: the marker is made over another account than the one asked about, so a seat's approval elsewhere reads as approved here. */
    expect(elsewhere[hex(byA.id)]!.approvedHere).toBe(false);
    /* Asked with no seat, nothing is said of any seat's approval. */
    expect((await roundsAsked(history, ids))[hex(byA.id)]).not.toHaveProperty('approvedHere');
  });

  it('WITH A SEAT, A PROPOSAL HELD SAYS WHETHER THAT SEAT RAISED IT, BY THE WITHDRAW KEY ITS HOLD CARRIES', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const steps: ContractHistoryEntry[] = [];
    const block = (height: number, calls: readonly (readonly [string, string])[]) => {
      const state = stateOf(sim);
      for (const [entryPoint, tx] of calls)
        steps.push({
          kind: 'call',
          transaction: tx,
          entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true
        });
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 1_800_000_000_010 },
      succeeded: true
    });
    const byA = aChange(sim, A, 3, 731);
    const byB = aChange(sim, B, 4, 732);
    const never = aChange(sim, A, 5, 733);
    await sim.as(byA.by).propose(byA.payload);
    await sim.as(byB.by).propose(byB.payload);
    block(11, [
      ['propose', '21'.repeat(32)],
      ['propose', '22'.repeat(32)]
    ]);
    await sim.as(B).approve(byA.id);
    block(12, [['approve', '23'.repeat(32)]]);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    const ids = [byA.id, byB.id, never.id].map(hex);
    const account = hex(sim.selfBytes());
    const asA = await roundsAsked(history, ids, { account, signingSecret: hex(A.secretKey) });
    const asB = await roundsAsked(history, ids, { account, signingSecret: hex(B.secretKey) });
    /* RED WHEN: the seat that raised a proposal is not read as its raiser - its raiser then cannot withdraw it from the wallet. */
    expect([asA[hex(byA.id)]!.raisedHere, asB[hex(byB.id)]!.raisedHere]).toEqual([true, true]);
    /* RED WHEN: a seat that approved, or never touched, another seat's proposal is read as its raiser - the wallet then builds a withdrawal the account refuses. */
    expect([asA[hex(byB.id)]!.raisedHere, asB[hex(byA.id)]!.raisedHere]).toEqual([false, false]);
    const mixed = [...account].map((c, i) => (i % 2 === 0 ? c.toUpperCase() : c)).join('');
    /* RED WHEN: the spelling asked with is the account's own, so no other spelling is tried. */
    expect(mixed).not.toBe(account);
    /* RED WHEN: the witness hashes the account's address as anything but its 32 bytes, so a raise's withdraw key changes. */
    expect(hex(sim.ledger.proposals.lookup(byA.id).withdrawKey)).toBe(
      hex(pureCircuits.withdrawKeyOf(pureCircuits.withdrawSecretOf(A.secretKey, sim.selfBytes(), byA.id)))
    );
    const mixedA = await roundsAsked(history, ids, { account: mixed, signingSecret: hex(A.secretKey) });
    /* RED WHEN: a seat asked about its account in another spelling makes another withdraw key than its witness made. */
    expect(mixedA[hex(byA.id)]!.raisedHere).toBe(true);
    const mixedB = await roundsAsked(history, ids, { account: mixed, signingSecret: hex(B.secretKey) });
    /* RED WHEN: a seat's approval marker over its account in another spelling is not the one over the account's own. */
    expect([mixedB[hex(byA.id)]!.approvedHere, asB[hex(byA.id)]!.approvedHere]).toEqual([true, true]);
    const elsewhere = await roundsAsked(history, ids, { account: 'ad'.repeat(32), signingSecret: hex(A.secretKey) });
    /* RED WHEN: the withdraw key is made over another account than the one asked about. */
    expect(elsewhere[hex(byA.id)]!.raisedHere).toBe(false);
    /* Never held, or asked with no seat, nothing is said of who raised it. */
    expect('raisedHere' in asA[hex(never.id)]!).toBe(false);
    expect((await roundsAsked(history, ids))[hex(byA.id)]).not.toHaveProperty('raisedHere');
    /* The account takes the raiser's own withdrawal; once it no longer holds the proposal, nothing is said of who raised it. */
    await sim.as(A).cancel(byA.id);
    block(13, [['cancel', '24'.repeat(32)]]);
    const closed = (await roundsAsked(history, ids, { account, signingSecret: hex(A.secretKey) }))[hex(byA.id)];
    expect(closed?.held).toBe('closed');
    expect(closed).not.toHaveProperty('raisedHere');
  });

  it("A VAULT'S START, ASKED WITH A SEAT, SAYS WHETHER THAT SEAT'S APPROVAL OF ITS ADOPTION IS ON THE CHAIN, OVER THIS ACCOUNT", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    const VAULT = '5a'.repeat(32);
    const round = adoptionRoundOf(pureCircuits, VAULT);
    await sim
      .as(sim.applying(A, { ...change(0n, 731), salt: Buffer.from(round.salt, 'hex') }))
      .propose(Buffer.from(round.payload, 'hex'));
    expect(hex(sim.proposalId(Buffer.from(round.payload, 'hex'), Buffer.from(round.salt, 'hex')))).toBe(round.proposal);
    const state = Buffer.from(stateOf(sim)).toString('base64');
    /* The vault as its deploy leaves it: no secret set. */
    const vaultState = Buffer.from(aVault({ notes: [], started: false }).serialize()).toString('base64');
    /* The worker's own handler, over the account's own ledger reader. */
    const standingAsked = async (account: string, seat?: Uint8Array) =>
      answeredTo(
        await answerVaultAsk(async () => workerDepsWith({}), {
          id: 1,
          network: 'undeployed',
          ask: 'start-standing',
          vault: VAULT,
          account,
          accountState: state,
          vaultState,
          now: '1',
          ...(seat === undefined ? {} : { seat: hex(seat) })
        }),
        'start-standing'
      ).standing.adoption;
    const account = hex(sim.selfBytes());
    /* RED WHEN: the worker drops the seat it was asked with - the raiser's start then cannot tell its raise counted. */
    expect((await standingAsked(account, A.secretKey))?.approvedHere).toBe(true);
    /* RED WHEN: another seat's approval is read as this one's - that seat then never approves the adoption. */
    expect((await standingAsked(account, B.secretKey))?.approvedHere).toBe(false);
    /* RED WHEN: the marker is made over another account than the one asked about. */
    expect((await standingAsked('ad'.repeat(32), A.secretKey))?.approvedHere).toBe(false);
    expect(await standingAsked(account)).not.toHaveProperty('approvedHere');
    const whole = answeredTo(
      await answerVaultAsk(async () => workerDepsWith({}), {
        id: 2,
        network: 'undeployed',
        ask: 'start-standing',
        vault: VAULT,
        account,
        accountState: state,
        vaultState,
        now: '1'
      }),
      'start-standing'
    ).standing;
    /* RED WHEN: the worker drops the account's count of removals, so no device can tell a secret a leaver may open. */
    expect(whole.removals).toBe(0);
  });

  it('A CLOSE IS READ FROM THE CALLS THAT SUCCEEDED; AN IDENTITY HELD AGAIN IS READ FROM ITS LATEST TIME; ONE OPENED AND CLOSED IN A BLOCK IS NEVER SEEN', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const steps: ContractHistoryEntry[] = [];
    /* Every step of one block carries the state after the whole block; a call names whether its transaction succeeded in full. */
    const block = (height: number, calls: readonly (readonly [string, string, boolean?])[]) => {
      const state = stateOf(sim);
      for (const [entryPoint, tx, ok] of calls) {
        steps.push({
          kind: 'call',
          transaction: tx,
          entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: ok !== false
        });
      }
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 1_800_000_000_010 },
      succeeded: true
    });
    const carried = aChange(sim, A, 3, 721);
    const again = aChange(sim, A, 4, 722);
    const quick = aChange(sim, A, 5, 723);
    await sim.as(carried.by).propose(carried.payload);
    await sim.as(again.by).propose(again.payload);
    /* A propose that failed beside the one that raised `carried`: the one that succeeded raised it. */
    block(11, [
      ['propose', '21'.repeat(32), false],
      ['propose', '22'.repeat(32)],
      ['propose', '23'.repeat(32), false]
    ]);
    await sim.as(B).approve(carried.id);
    await sim.as(again.by).cancel(again.id);
    block(12, [
      ['approve', '25'.repeat(32)],
      ['cancel', '26'.repeat(32)]
    ]);
    /* `carried` is carried out in a block where somebody's withdrawal of another proposal failed. */
    await sim.seatInvited(carried.id, carried.invitee);
    block(13, [
      ['cancel', '27'.repeat(32), false],
      ['seatInvited', '28'.repeat(32)]
    ]);
    /* `again` is proposed again under the same salt: the same identity, held a second time. */
    await sim.as(again.by).propose(again.payload);
    /* `quick` is proposed and withdrawn within one block: no block's state ever holds it. */
    await sim.as(quick.by).propose(quick.payload);
    await sim.as(quick.by).cancel(quick.id);
    block(14, [
      ['propose', '29'.repeat(32)],
      ['propose', '2a'.repeat(32)],
      ['cancel', '2b'.repeat(32)]
    ]);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    const r = await roundsAsked(
      history,
      [carried.id, again.id, quick.id].map((id) => hex(id))
    );
    /* RED WHEN: a failed call of the block that closed it is named among the calls that closed it - a change carried out beside a failed withdrawal would read withdrawn. */
    expect(r[hex(carried.id)]!.closedBy).toEqual(['seatInvited']);
    /* RED WHEN: a propose whose transaction failed is counted beside the one that raised it, so the one that did is not named. */
    expect(r[hex(carried.id)]!.txRef).toBe('22'.repeat(32));
    /* RED WHEN: a proposal carried out reads with no approvals, or without the bar it was carried at: it closed at 2 of 2. */
    expect(r[hex(carried.id)]).toMatchObject({ held: 'closed', approvals: 2, needed: 2 });
    /* RED WHEN: an identity held again after it closed is read from its first time held - closed, with that time's block and call. */
    /* Raised again under the same salt, it counts its raiser once more although the raiser's approval was burned the first time. */
    expect(r[hex(again.id)]).toEqual({
      held: 'open',
      approvals: 1,
      raisedAt: 1_800_000_000_014,
      needed: 2,
      atRaise: { head: '00'.repeat(32), seatBar: 2 }
    });
    /* What the chain cannot show: a proposal opened and closed within one block reads as never held. */
    expect(r[hex(quick.id)]).toEqual({ held: 'never', approvals: 0 });
  });

  it("EACH CALL OF A BLOCK IS READ FROM ITS TRANSACTION'S BYTES: TWO RAISES IN ONE BLOCK KEEP THEIR OWN TRANSACTIONS, AND A CARRY BESIDE ANOTHER PROPOSAL'S WITHDRAWAL CLOSES ONLY ITS OWN", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const steps: ContractHistoryEntry[] = [];
    let pending: {
      readonly tx: string;
      readonly entryPoint: string;
      readonly calls: { call: runtime.CallProofData; entryPoint: string; address?: string }[];
    }[] = [];
    /* The call the simulator just ran, in a transaction of its own, with any call to another contract the test adds beside it. */
    const ran = (
      tx: string,
      entryPoint: string,
      beside: { call: runtime.CallProofData; entryPoint: string; address?: string }[] = []
    ) => {
      pending.push({ tx, entryPoint, calls: [{ call: sim.lastCall, entryPoint }, ...beside] });
    };
    const block = (height: number) => {
      const state = stateOf(sim);
      for (const t of pending) {
        steps.push({
          kind: 'call',
          transaction: t.tx,
          entryPoint: t.entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true,
          raw: transactionOfCalls(t.calls)
        });
      }
      pending = [];
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 1_800_000_000_010 },
      succeeded: true
    });
    const carried = aChange(sim, A, 3, 751);
    const withdrawn = aChange(sim, A, 4, 752);
    await sim.as(carried.by).propose(carried.payload);
    ran('51'.repeat(32), 'propose');
    await sim.as(withdrawn.by).propose(withdrawn.payload);
    ran('52'.repeat(32), 'propose');
    block(11);
    await sim.as(B).approve(carried.id);
    ran('53'.repeat(32), 'approve');
    block(12);
    await sim.as(withdrawn.by).cancel(withdrawn.id);
    /* Beside the withdrawal, a call to another contract that runs the same operations on that contract's own state. */
    ran('54'.repeat(32), 'cancel', [{ call: sim.lastCall, entryPoint: 'payout', address: 'cd'.repeat(32) }]);
    await sim.seatInvited(carried.id, carried.invitee);
    ran('55'.repeat(32), 'seatInvited');
    block(13);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    formsAsked.length = 0;
    const asked = await answerVaultAsk(
      async () =>
        workerDepsWith({
          ledger: unprovenLedger,
          historyAt: () => history
        }),
      {
        id: 1,
        network: 'undeployed',
        ask: 'rounds-on-chain',
        account: sim.address,
        indexer: INDEXER,
        chainIds: [hex(carried.id), hex(withdrawn.id)]
      }
    );
    const r = answeredTo(asked, 'rounds-on-chain').rounds;
    /* RED WHEN: a raise is named only when it is the one propose of its block, so two raised in one block name no transaction. */
    expect([r[hex(carried.id)]?.txRef, r[hex(withdrawn.id)]?.txRef]).toEqual(['51'.repeat(32), '52'.repeat(32)]);
    /* RED WHEN: a close is named by every call of its block: a change carried out beside another proposal's withdrawal reads withdrawn. */
    expect(r[hex(carried.id)]).toMatchObject({ held: 'closed', approvals: 2, needed: 2, closedBy: ['seatInvited'] });
    /* RED WHEN: a call to another contract in the withdrawal's transaction is read as the account's. */
    expect(r[hex(withdrawn.id)]).toMatchObject({ held: 'closed', closedBy: ['cancel'] });
    const [wasCarried, wasWithdrawn] = await standingOnChainHere({ roundsOnChain: async () => r }, [
      { id: 'carried', chainId: hex(carried.id), status: 'open' },
      { id: 'withdrawn', chainId: hex(withdrawn.id), status: 'open' }
    ]);
    /* RED WHEN: the change carried out reads withdrawn because another proposal was withdrawn in its block. */
    expect([wasCarried!.status, wasWithdrawn!.status]).toEqual(['executed', 'cancelled']);
    /* RED WHEN: the bytes are read in any form but the one the chain holds them in: signed, proved and bound. */
    expect(formsAsked.length).toBeGreaterThan(0);
    expect(new Set(formsAsked.map((f) => f.join(' ')))).toEqual(new Set(['signature proof binding']));
    /* RED WHEN: bytes that are not a transaction are passed over, so the block is read as though they were not there. */
    const broken: ContractHistory = { latest: history.latest, of: async () => [...steps] };
    await expect(
      answerVaultAsk(
        async () =>
          workerDepsWith({
            ledger: ledgerReading(() => {
              throw new Error('not a transaction');
            }),
            historyAt: () => broken
          }),
        {
          id: 2,
          network: 'undeployed',
          ask: 'rounds-on-chain',
          account: 'ab'.repeat(32),
          indexer: INDEXER,
          chainIds: [hex(carried.id)]
        }
      )
    ).rejects.toThrow(/could not be read/u);
    /* Asked at another indexer, so the worker reads this history afresh. */
    const unexplained: ContractHistory = {
      latest: history.latest,
      of: async () =>
        steps.map((x) =>
          x.block.height === 13 ? { ...x, raw: steps.find((y) => y.transaction === '53'.repeat(32))!.raw } : x
        )
    };
    const told = answeredTo(
      await answerVaultAsk(
        async () =>
          workerDepsWith({
            ledger: unprovenLedger,
            historyAt: () => unexplained
          }),
        {
          id: 3,
          network: 'undeployed',
          ask: 'rounds-on-chain',
          account: sim.address,
          indexer: { ...INDEXER, indexerUri: 'https://another.indexer.example' },
          chainIds: [hex(carried.id), hex(withdrawn.id)]
        }
      ),
      'rounds-on-chain'
    ).rounds;
    /* RED WHEN: one close that no call explains stops every other answer, or is put down to a call that did not make it. */
    expect(told[hex(carried.id)]).toMatchObject({ held: 'closed', closedBy: [] });
    expect(told[hex(withdrawn.id)]).toMatchObject({ held: 'closed', txRef: '52'.repeat(32) });
  });

  it('A CLOSED PROPOSAL IS READ AT THE LAST STATE THAT HELD IT: APPROVALS GIVEN IN THE BLOCK THAT CLOSED IT ARE NOT SEEN', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const steps: ContractHistoryEntry[] = [];
    const block = (height: number, calls: readonly (readonly [string, string])[]) => {
      const state = stateOf(sim);
      for (const [entryPoint, tx] of calls)
        steps.push({
          kind: 'call',
          transaction: tx,
          entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true
        });
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 1_800_000_000_010 },
      succeeded: true
    });
    const carried = aChange(sim, A, 3, 741);
    await sim.as(carried.by).propose(carried.payload);
    block(11, [['propose', '31'.repeat(32)]]);
    /* Approved and carried out in one block: no state the indexer serves shows the second approval. */
    await sim.as(B).approve(carried.id);
    await sim.seatInvited(carried.id, carried.invitee);
    block(12, [
      ['approve', '32'.repeat(32)],
      ['seatInvited', '33'.repeat(32)]
    ]);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    const r = await roundsAsked(history, [hex(carried.id)]);
    /* RED WHEN: a closed proposal is read with no count at all, rather than the count of the last state that held it. */
    expect(r[hex(carried.id)]).toEqual({
      held: 'closed',
      approvals: 1,
      needed: 2,
      raisedAt: 1_800_000_000_011,
      txRef: '31'.repeat(32),
      closedBy: ['approve', 'seatInvited'],
      atRaise: { head: '00'.repeat(32), seatBar: 2 }
    });
  });

  it('A RUN HELD READS THE TIME ITS WINDOW OPENS, AS THE ACCOUNT HOLDS IT; THE PAID ASK SAYS WHICH OF ITS LEAVES THE ACCOUNT RECORDS PAID', async () => {
    const NOW = 1_800_000_000;
    const OPENS = BigInt(NOW - 3_600);
    const CLOSES = BigInt(NOW + 3_600);
    const VAULT = new Uint8Array(32).fill(0xa1);
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    await sim.adoptVault(VAULT, [A, B]);
    const steps: ContractHistoryEntry[] = [];
    const block = (height: number, calls: readonly (readonly [string, string])[]) => {
      const state = stateOf(sim);
      for (const [entryPoint, tx] of calls)
        steps.push({
          kind: 'call',
          transaction: tx,
          entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: true
        });
    };
    steps.push({
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(sim),
      block: { height: 10, at: 1_800_000_000_010 },
      succeeded: true
    });
    const leaves = [0x41, 0x42].map((n) =>
      payoutLeafOf({
        details: hex(new Uint8Array(32).fill(n)),
        nonce: hex(new Uint8Array(32).fill(n + 0x10))
      })
    );
    const root = rootOfTestLeaves(leaves);
    const c = change(0n, 751);
    await sim
      .as(sim.applying(A, c))
      .proposeRun({ root: Buffer.from(root, 'hex'), payees: 2n, from: OPENS, until: CLOSES, vault: VAULT });
    const id = sim.proposalId(pureCircuits.runPayload(Buffer.from(root, 'hex'), 2n, OPENS, CLOSES, 0n), c.salt, VAULT);
    block(11, [['propose', '41'.repeat(32)]]);
    const rounds = await roundsAsked({ latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] }, [
      hex(id)
    ]);
    /* RED WHEN: a run's window is not read off the chain, so a device cannot tell a run that has not opened yet from one that has. */
    expect(rounds[hex(id)]).toMatchObject({ held: 'open', approvals: 1, opensAt: Number(OPENS) });
    await sim.as(sim.applying(B, c)).approve(id);
    await sim.as(sim.applying(A, c)).recordPaymentFromVault({
      proposal: id,
      vault: VAULT,
      root: Buffer.from(root, 'hex'),
      payees: 2n,
      from: OPENS,
      until: CLOSES,
      salt: c.salt,
      details: new Uint8Array(32).fill(0x41),
      nonce: new Uint8Array(32).fill(0x51),
      amount: TEST_AMOUNT,
      asset: TEST_TOKEN_BYTES,
      path: sumTreeOfLeaves(
        leaves,
        leaves.map(() => TEST_AMOUNT),
        hex(TEST_TOKEN_BYTES)
      ).pathFor(0)
    });
    block(12, [
      ['approve', '42'.repeat(32)],
      ['recordPaymentFromVault', '43'.repeat(32)]
    ]);
    const history: ContractHistory = { latest: async () => steps.at(-1)!.transaction, of: async () => [...steps] };
    const paid = await answerVaultAsk(
      async () =>
        workerDepsWith({
          historyAt: (indexer: typeof INDEXER) => {
            expect(indexer).toEqual(INDEXER);
            return history;
          }
        }),
      {
        id: 1,
        network: 'undeployed',
        ask: 'paid-leaves',
        account: 'ad'.repeat(32),
        indexer: INDEXER,
        leaves: leaves.map((l) => l.toUpperCase())
      }
    );
    /* RED WHEN: the worker cannot say from the account's latest state whether a leaf is paid, or says an unpaid leaf is paid. */
    expect(paid).toEqual({
      id: 1,
      ok: true,
      ask: 'paid-leaves',
      paid: { [leaves[0]!.toLowerCase()]: true, [leaves[1]!.toLowerCase()]: false }
    });
  });

  it('A RUN CHARGED TO ITS PERIOD IS CLEARED, AND AN IDENTITY THAT IS NOT THIRTY-TWO BYTES IS NOT ASKED ABOUT', () => {
    const ID = 'ab'.repeat(32);
    /* A ledger view of the test's: one run, charged to its period or not. */
    const deps = (charged: boolean | null): ReadsOfRounds => ({
      accountPure: pureCircuits,
      accountLedger: () =>
        anAccountLedger({
          removals: 0n,
          proposals: { member: () => charged !== null, lookup: () => aProposalRecord() },
          proposalState: { member: () => charged !== null, lookup: () => ({ ...NO_RUN_STATE, charged: charged! }) },
          approvalCounts: { member: () => charged !== null, lookup: () => ({ read: () => 2n }) }
        }),
      runtimeState: { deserialize: () => new runtime.ContractState() }
    });
    const steps = [
      {
        kind: 'call',
        transaction: '21'.repeat(32),
        entryPoint: 'propose',
        state: new Uint8Array(1),
        block: { height: 21, at: 21 },
        succeeded: true
      }
    ];
    /* RED WHEN: a run charged to its period reads as merely open. */
    expect(roundsOnChainIn(deps(true), steps, [ID]).get(ID)).toEqual({
      held: 'cleared',
      approvals: 2,
      needed: 0,
      opensAt: 0,
      raisedAt: 21,
      txRef: '21'.repeat(32)
    });
    expect(roundsOnChainIn(deps(false), steps, [ID]).get(ID)?.held).toBe('open');
    /* RED WHEN: an identity of any other length is asked of the account. */
    expect(() => roundsOnChainIn(deps(null), steps, ['ab'])).toThrow(/not thirty-two bytes/);
  });
});

describe("A PAYROLL RUN VOUCHES FOR THE HEAD IT WAS RAISED OVER ONLY ONCE PAID OR CHARGED WITH THE ACCOUNT'S THRESHOLD OF APPROVALS", () => {
  const RUN = 'a1'.repeat(32);
  const OTHER = 'a2'.repeat(32);
  type Held = {
    approvals: bigint;
    raisedAtRemovals: bigint;
    charged?: boolean;
    paid?: boolean;
    needed?: bigint;
    governance?: boolean;
  };
  /** One block's state, as a ledger view of the test's: the account's threshold, its removals so far, and each proposal it holds. */
  type State = { threshold: bigint; removals: bigint; held: Record<string, Held> };
  const viewOf = (st: State) => {
    const at = (id: Uint8Array) => st.held[hex(id)];
    const isRun = (id: Uint8Array) => at(id) !== undefined && at(id)!.governance !== true;
    const recordOf = (h: Held) =>
      aProposalRecord({
        kind: h.governance === true ? ProposalKind.governance : ProposalKind.run,
        needed: h.needed ?? 0n,
        removals: h.raisedAtRemovals
      });
    return anAccountLedger({
      threshold: st.threshold,
      removals: st.removals,
      proposals: {
        member: (id: Uint8Array) => at(id) !== undefined,
        lookup: (id: Uint8Array) => recordOf(at(id)!),
        [Symbol.iterator]: function* (): Generator<[Uint8Array, ReturnType<typeof recordOf>]> {
          for (const [id, h] of Object.entries(st.held)) yield [Buffer.from(id, 'hex'), recordOf(h)];
        }
      },
      proposalState: {
        member: isRun,
        lookup: (id: Uint8Array) => ({ ...NO_RUN_STATE, charged: at(id)!.charged === true })
      },
      uses: { member: isRun, lookup: (id: Uint8Array) => ({ read: () => (at(id)!.paid === true ? 1n : 0n) }) },
      approvalCounts: {
        member: (id: Uint8Array) => at(id) !== undefined,
        lookup: (id: Uint8Array) => ({ read: () => at(id)!.approvals })
      }
    });
  };
  /* Each state's bytes name its place by their first byte: the reader answers for the state read last. */
  const readerOver = (
    states: readonly State[],
    accountPure: GovernedCallDeps['accountPure'] = pureCircuits
  ): ReadsOfRounds => {
    let read = 0;
    return {
      accountPure,
      runtimeState: {
        deserialize: (state: Uint8Array) => {
          read = state[0] ?? 0;
          return new runtime.ContractState();
        }
      },
      accountLedger: () => viewOf(states[read]!)
    };
  };
  const vouching = (states: readonly State[], accountPure: GovernedCallDeps['accountPure'] = pureCircuits) =>
    vouchingRunsIn(
      readerOver(states, accountPure),
      states.map((_, i) => ({ state: Uint8Array.of(i), block: { height: 30 + i, at: 3000 + i } })),
      'ac'.repeat(32)
    );
  const cleared = (approvals: bigint, raisedAtRemovals = 0n): Held => ({ approvals, raisedAtRemovals, charged: true });
  const paid = (approvals: bigint, raisedAtRemovals = 0n): Held => ({ approvals, raisedAtRemovals, paid: true });
  const open = (approvals: bigint): Held => ({ approvals, raisedAtRemovals: 0n });

  it('AN OPEN PROPOSAL RAISED BEFORE A SIGNER WAS REMOVED IS READ AS ONE THE ACCOUNT WILL NEVER CARRY OUT', () => {
    const standing = (states: readonly State[]) =>
      roundsOnChainIn(
        readerOver(states),
        states.map((_, i) => ({
          kind: 'call',
          transaction: `3${i}`.repeat(32),
          entryPoint: 'propose',
          state: Uint8Array.of(i),
          block: { height: 30 + i, at: 3000 + i },
          succeeded: true
        })),
        [RUN]
      ).get(RUN);
    /* RED WHEN: a proposal whose hold took a count of removals the account has since moved past is read as one it can still carry out. */
    expect(
      standing([
        { threshold: 2n, removals: 0n, held: { [RUN]: open(2n) } },
        { threshold: 2n, removals: 1n, held: { [RUN]: open(2n) } }
      ])?.outrun
    ).toBe(true);
    expect(
      standing([{ threshold: 2n, removals: 1n, held: { [RUN]: { ...open(2n), raisedAtRemovals: 1n } } }])?.outrun
    ).toBeUndefined();
    /* RED WHEN: how many signers were removed since a run was raised is not read off the chain, so a run is judged at its bar when the account needs one more approval for each removal. */
    expect(
      standing([
        { threshold: 2n, removals: 0n, held: { [RUN]: open(2n) } },
        { threshold: 2n, removals: 2n, held: { [RUN]: open(2n) } }
      ])?.removals
    ).toBe(2);
    /* RED WHEN: a proposal raised after the latest removal is said to have signers removed since it was raised. */
    expect(
      standing([{ threshold: 2n, removals: 1n, held: { [RUN]: { ...open(2n), raisedAtRemovals: 1n } } }])?.removals
    ).toBeUndefined();
  });

  it('AN OPEN PROPOSAL CARRIES THE APPROVALS THE ACCOUNT RECORDED IT AS NEEDING WHEN IT WAS RAISED', () => {
    const standing = (states: readonly State[]) =>
      roundsOnChainIn(
        readerOver(states),
        states.map((_, i) => ({
          kind: 'call',
          transaction: `3${i}`.repeat(32),
          entryPoint: 'propose',
          state: Uint8Array.of(i),
          block: { height: 30 + i, at: 3000 + i },
          succeeded: true
        })),
        [RUN]
      ).get(RUN);
    /* RED WHEN: the approvals the account's hold says a proposal needed when it was raised are not read off the chain, so a removal is counted against the seat bar now alone. */
    expect(standing([{ threshold: 2n, removals: 0n, held: { [RUN]: { ...open(2n), needed: 3n } } }])?.needed).toBe(3);
  });

  it("A RUN CHARGED, OR PAID, WITH AT LEAST THE ACCOUNT'S THRESHOLD VOUCHES, AS OF THE LAST BLOCK THAT SHOWS IT SO", () => {
    /* RED WHEN: a run the account charged to its period with its threshold of approvals vouches for nothing. */
    expect(
      vouching([
        { threshold: 2n, removals: 0n, held: { [RUN]: open(1n) } },
        { threshold: 2n, removals: 0n, held: { [RUN]: cleared(2n) } }
      ])
    ).toEqual([{ chainId: RUN, height: 31, at: 3001 }]);
    /* RED WHEN: a run marked paid from with its threshold of approvals vouches for nothing. */
    expect(vouching([{ threshold: 2n, removals: 0n, held: { [RUN]: paid(2n) } }])).toEqual([
      { chainId: RUN, height: 30, at: 3000 }
    ]);
    /* RED WHEN: a run is read from its first marked block rather than its last; one the account has since closed still vouches, as of the last block that showed it. */
    expect(
      vouching([
        { threshold: 1n, removals: 0n, held: { [RUN]: paid(1n) } },
        { threshold: 1n, removals: 0n, held: { [RUN]: paid(1n) } },
        { threshold: 1n, removals: 0n, held: {} }
      ])
    ).toEqual([{ chainId: RUN, height: 31, at: 3001 }]);
  });

  it("A RUN SHORT OF THE ACCOUNT'S THRESHOLD, PLUS ONE FOR EVERY SIGNER REMOVED SINCE IT WAS RAISED, OR NEVER PAID OR CHARGED, VOUCHES FOR NOTHING", () => {
    /* RED WHEN: a run approved under a vault's lower threshold, below the account's, vouches. */
    expect(vouching([{ threshold: 2n, removals: 0n, held: { [RUN]: cleared(1n) } }])).toEqual([]);
    /* RED WHEN: a removal since it was raised is not counted against its approvals, as the account counts it before it pays. */
    expect(vouching([{ threshold: 2n, removals: 1n, held: { [RUN]: paid(2n) } }])).toEqual([]);
    expect(vouching([{ threshold: 2n, removals: 1n, held: { [RUN]: paid(3n) } }])).toEqual([
      { chainId: RUN, height: 30, at: 3000 }
    ]);
    expect(vouching([{ threshold: 2n, removals: 3n, held: { [RUN]: paid(3n, 2n) } }])).toEqual([
      { chainId: RUN, height: 30, at: 3000 }
    ]);
    /* RED WHEN: the last block showing it marked is not the one counted: a removal after it was paid stops it vouching. */
    expect(
      vouching([
        { threshold: 2n, removals: 0n, held: { [RUN]: paid(2n) } },
        { threshold: 2n, removals: 1n, held: { [RUN]: paid(2n) } }
      ])
    ).toEqual([]);
    /* RED WHEN: an open proposal, approved but neither paid nor charged, vouches. */
    expect(vouching([{ threshold: 1n, removals: 0n, held: { [RUN]: open(5n), [OTHER]: cleared(1n) } }])).toEqual([
      { chainId: OTHER, height: 30, at: 3000 }
    ]);
    /* RED WHEN: a governance proposal is read as a run that vouches, or stops the read. */
    expect(
      vouching([
        { threshold: 1n, removals: 0n, held: { [RUN]: { ...cleared(5n), governance: true }, [OTHER]: cleared(1n) } }
      ])
    ).toEqual([{ chainId: OTHER, height: 30, at: 3000 }]);
  });

  it("A RUN RAISED NEEDING MORE THAN THE ACCOUNT'S THRESHOLD VOUCHES ONLY AT THE BAR IT WAS RAISED AT, AS THE ACCOUNT COUNTS IT", () => {
    /* RED WHEN: the device counts a run against the account's threshold alone, below the bar the run was raised at. */
    expect(vouching([{ threshold: 2n, removals: 0n, held: { [RUN]: { ...paid(2n), needed: 3n } } }])).toEqual([]);
    expect(vouching([{ threshold: 2n, removals: 0n, held: { [RUN]: { ...paid(3n), needed: 3n } } }])).toEqual([
      { chainId: RUN, height: 30, at: 3000 }
    ]);
    /* RED WHEN: the device adds the removals to the account's threshold instead of to the higher of it and the run's bar. */
    expect(vouching([{ threshold: 2n, removals: 1n, held: { [RUN]: { ...cleared(3n), needed: 3n } } }])).toEqual([]);
    expect(vouching([{ threshold: 2n, removals: 1n, held: { [RUN]: { ...cleared(4n), needed: 3n } } }])).toEqual([
      { chainId: RUN, height: 30, at: 3000 }
    ]);
  });

  it("THE BAR IS THE ACCOUNT'S OWN COUNT: A DEVICE NOT GIVEN IT REFUSES TO READ RATHER THAN COUNTING FOR ITSELF", () => {
    const { runApprovalsNeeded: _, ...without } = pureCircuits;
    /* RED WHEN: vouchingRunsIn counts a run's approvals by a sum of its own when the account's circuit is missing. */
    expect(() => vouching([{ threshold: 2n, removals: 0n, held: { [RUN]: paid(2n) } }], without)).toThrow(
      /was not read. Reload the page/
    );
    /* RED WHEN: vouchingRunsIn stops asking the account's circuit, so a bar the account sets is not the one a run vouches at. */
    const asked: bigint[][] = [];
    const counting = {
      ...pureCircuits,
      runApprovalsNeeded: (...a: [bigint, bigint, bigint, bigint]) => {
        asked.push(a);
        return 9n;
      }
    };
    expect(
      vouching([{ threshold: 2n, removals: 1n, held: { [RUN]: { ...paid(5n, 0n), needed: 3n } } }], counting)
    ).toEqual([]);
    expect(asked).toEqual([[3n, 2n, 1n, 0n]]);
  });
});

describe("THE IDENTITY A LEG'S RUN HAS, RAISED OVER THE HEAD IT SEALS, IS MADE AGAIN BY THE ACCOUNT'S OWN FUNCTIONS", () => {
  const run = {
    root: 'ab'.repeat(32),
    payees: '3',
    opensAt: '1800000000',
    closesAt: '1800600000',
    required: '2',
    vault: 'cd'.repeat(32),
    head: '1a'.repeat(32),
    r: '2b'.repeat(32)
  };
  const raisedAs = (head: string) =>
    hex(
      pureCircuits.proposalIdOf(
        pureCircuits.runPayload(Buffer.from(run.root, 'hex'), 3n, 1_800_000_000n, 1_800_600_000n, 2n),
        Buffer.from(run.vault, 'hex'),
        pureCircuits.retrySaltOf(NO_LEG(), Buffer.from(vouchedFreshOf(head, run.r), 'hex'))
      )
    );

  it('IS THE IDENTITY ITS RAISER PROPOSED, AND ANOTHER HEAD, WINDOW OR VAULT MAKES ANOTHER; A RUN OF NO VAULT VOUCHES FOR NOTHING', () => {
    const deps = { accountPure: pureCircuits };
    /* RED WHEN: the identity is made other than as every raising device makes it - its salt over no leg and the fresh half made from the head and value. */
    expect(vouchedRunIdentityOf(deps, run)).toBe(raisedAs(run.head));
    /* RED WHEN: the head is left out of what the identity is made from, so a run vouches for any head. */
    expect(vouchedRunIdentityOf(deps, { ...run, head: '1c'.repeat(32) })).not.toBe(raisedAs(run.head));
    expect(vouchedRunIdentityOf(deps, { ...run, closesAt: '1800600001' })).not.toBe(raisedAs(run.head));
    /* RED WHEN: a run of no vault - a governance record - is taken to vouch. */
    expect(vouchedRunIdentityOf(deps, { ...run, vault: hex(pureCircuits.noVault()) })).toBeNull();
    /* RED WHEN: a sealed pair naming the empty head is made into an identity. */
    expect(vouchedRunIdentityOf(deps, { ...run, head: '00'.repeat(32) })).toBeNull();
  });
});
