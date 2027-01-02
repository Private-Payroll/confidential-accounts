/**
 * A transaction applied only in part: each of its calls is read by what the parts that applied did, from the account's
 * history in the worker, and one that nothing explains stops no other answer.
 */
import type * as runtime from '@midnight-ntwrk/compact-runtime';
import type { ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';
import { answeredTo, workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { answerVaultAsk } from 'vaults-web-shared/vault-worker-entry.js';
import type { VaultAsk } from 'vaults-web-shared/vault-worker-wire.js';
import { describe, expect, it } from 'vitest';

import { ledgerReading, readUnproven } from './a-ledger-reading-unproven-transactions.js';
import {
  AccountSimulator,
  change,
  invitedAddressFor,
  invitePayloadFor,
  leafOfDevice,
  privateStateFor,
  removalPayloadFor,
  transactionOfCalls
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unprovenLedger = ledgerReading((_form, raw) => readUnproven(raw));
const at = (height: number) => 1_800_000_000_000 + height;

/** How a call's transaction went: in full, or in part with each part's result, and which part held what the call does. */
interface Went {
  readonly parts?: ContractHistoryEntry['parts'];
  readonly fallible?: boolean;
}
/** The part of a stranger's or a payer's beside the call failed; or the call's own did; or no result is served. */
const OTHER_FAILED: Went = {
  parts: [
    { id: 0, success: true },
    { id: 7, success: false }
  ]
};
const ITS_OWN_APPLIED: Went = {
  fallible: true,
  parts: [
    { id: 1, success: true },
    { id: 7, success: false }
  ]
};
const ITS_OWN_FAILED: Went = {
  fallible: true,
  parts: [
    { id: 0, success: true },
    { id: 1, success: false }
  ]
};
const NO_RESULT: Went = { fallible: true, parts: [] };

const anAccount = async (holders: readonly (typeof A)[]) => {
  const sim = await AccountSimulator.liveAccount([...holders], 2n);
  sim.at(1_800_000_000);
  const stateOf = (): Uint8Array => sim.contractStateForCall.serialize();
  const steps: ContractHistoryEntry[] = [
    {
      kind: 'deploy',
      transaction: '00'.repeat(32),
      state: stateOf(),
      block: { height: 10, at: at(10) },
      succeeded: true
    }
  ];
  let pending: { entryPoint: string; call: runtime.CallProofData; went: Went }[] = [];
  let indexers = 0;
  return {
    sim,
    ran: (entryPoint: string, went: Went = {}, call = sim.lastCall) => {
      pending.push({ entryPoint, call, went });
    },
    block: (height: number) => {
      const state = stateOf();
      pending.forEach(({ entryPoint, call, went }, i) =>
        steps.push({
          kind: 'call',
          transaction: `${height}${i}`.padStart(64, '0'),
          entryPoint,
          state,
          block: { height, at: at(height) },
          succeeded: went.parts === undefined,
          ...(went.parts === undefined ? {} : { parts: went.parts }),
          raw: transactionOfCalls([{ call, entryPoint, fallible: went.fallible ?? false }])
        })
      );
      pending = [];
    },
    /** Asks the worker, each time at an indexer of its own, so no history read before answers. */
    asks: (ask: (indexer: { indexerUri: string; indexerWsUri: string }) => VaultAsk) => {
      indexers += 1;
      const indexer = { indexerUri: `https://indexer-${indexers}.example`, indexerWsUri: `wss://${indexers}.example` };
      const held = [...steps];
      const history = { latest: async () => held.at(-1)!.transaction, of: async () => held };
      return answerVaultAsk(
        async () => workerDepsWith({ ledger: unprovenLedger, historyAt: () => history }),
        ask(indexer)
      );
    }
  };
};
type Account = Awaited<ReturnType<typeof anAccount>>;

const roundsOf = async (a: Account, chainIds: readonly string[]) =>
  answeredTo(
    await a.asks((indexer) => ({
      id: 1,
      network: 'undeployed',
      ask: 'rounds-on-chain',
      account: a.sim.address,
      indexer,
      chainIds
    })),
    'rounds-on-chain'
  ).rounds;
const anchorsOf = async (a: Account) =>
  answeredTo(
    await a.asks((indexer) => ({
      id: 1,
      network: 'undeployed',
      ask: 'anchors-on-chain',
      account: a.sim.address,
      indexer
    })),
    'anchors-on-chain'
  );

describe('A TRANSACTION APPLIED ONLY IN PART', () => {
  const invited = (sim: AccountSimulator, n: number, seed: number) => {
    const who = privateStateFor(n);
    const c = change(0n, seed);
    const invite = invitedAddressFor(who);
    const payload = invitePayloadFor(who, invite);
    return { by: sim.applying(A, c), payload, id: sim.proposalId(payload, c.salt), who, invite, salt: c.salt };
  };

  it.each([
    ['in the part that always runs', OTHER_FAILED, ['cancel']],
    ['in a part of its own that applied', ITS_OWN_APPLIED, ['cancel']],
    ['in a part whose result is not served', NO_RESULT, []]
  ] as const)(
    'a proposal it closed %s is told so, and an approved one beside it is still listed',
    async (_, went, by) => {
      const a = await anAccount([A, B]);
      const dead = invited(a.sim, 4, 101);
      const approved = invited(a.sim, 5, 102);
      for (const one of [dead, approved]) {
        await a.sim.as(one.by).propose(one.payload);
        a.ran('propose');
      }
      a.block(11);
      await a.sim.as(B).approve(approved.id);
      a.ran('approve');
      await a.sim.as(dead.by).cancel(dead.id);
      a.ran('cancel', went);
      a.block(12);
      const read = await roundsOf(a, [hex(dead.id), hex(approved.id)]);
      /* RED WHEN: one proposal closed in such a transaction stops every list of the company, and paying its approved runs. */
      expect(read[hex(approved.id)]).toMatchObject({ held: 'open', approvals: 2 });
      /* RED WHEN: the call that closed it is not named, or one is named whose part is not shown to have applied. */
      expect(read[hex(dead.id)]).toMatchObject({ held: 'closed', closedBy: by });
    }
  );

  it.each([
    ['failed', ITS_OWN_FAILED],
    ['has no result served', NO_RESULT]
  ] as const)(
    'a removal and a seating whose own part %s are passed over, beside ones that applied',
    async (_, went) => {
      const a = await anAccount([A, B, C]);
      const c = change(0n, 201);
      const payload = removalPayloadFor(a.sim.leafOf(C));
      await a.sim.as(a.sim.applying(A, c)).propose(payload);
      a.ran('propose');
      const id = a.sim.proposalId(payload, c.salt);
      await a.sim.as(B).approve(id);
      a.ran('approve');
      a.block(11);
      await a.sim.as(a.sim.applying(A, c)).removeSigner(a.sim.leafOf(C), id);
      a.ran('removeSignerAndSetThreshold', ITS_OWN_APPLIED);
      a.block(12);
      a.ran('removeSignerAndSetThreshold', went);
      a.block(13);
      const taken = invited(a.sim, 6, 202);
      await a.sim.as(taken.by).propose(taken.payload);
      a.ran('propose');
      await a.sim.as(B).approve(taken.id);
      a.ran('approve');
      a.block(14);
      await a.sim.seatInvited(taken.id, { ...taken.who, invite: taken.invite, proposalSalt: taken.salt });
      a.ran('seatInvited', ITS_OWN_APPLIED);
      a.block(15);
      a.ran('seatInvited', went);
      a.block(16);

      const read = await anchorsOf(a);
      /* RED WHEN: a removal in such a transaction is missed, or a second press of it that failed stops every read of the records. */
      expect(read.removals[hex(a.sim.leafOf(C))]?.map((r) => r.proposal)).toEqual([hex(id)]);
      /* RED WHEN: the last removal is not the block the account counted it in. */
      expect(read.lastRemoval).toBe(at(12));
      const seats = answeredTo(
        await a.asks((indexer) => ({
          id: 1,
          network: 'undeployed',
          ask: 'invited-seats',
          account: a.sim.address,
          indexer,
          proposals: [hex(taken.id)]
        })),
        'invited-seats'
      ).seats;
      /* RED WHEN: a seat taken in such a transaction reads as none, or a second press that failed refuses every invitation. */
      expect(seats[hex(taken.id)]).toBe(hex(leafOfDevice(taken.who)));
    }
  );

  it('a recovery of the records in such a transaction still reads as one', async () => {
    const a = await anAccount([A, B]);
    const first = new Uint8Array(32).fill(1);
    await a.sim.as(A).anchor(new Uint8Array(32), first);
    a.ran('anchor');
    a.block(11);
    const head = a.sim.anchorHead()!;
    const { id, c, latest } = await a.sim.approvedRecovery(head, new Uint8Array(32).fill(9), [A, B]);
    await a.sim.as(a.sim.applying(A, c)).recoverAnchor(head, new Uint8Array(32).fill(9), head, latest, id);
    a.ran('recoverAnchor', OTHER_FAILED);
    a.block(12);
    /* RED WHEN: a recovery is taken for an ordinary anchor, so a service its batches gave up goes on proving. */
    expect((await anchorsOf(a)).landed.map((x) => x.recovered)).toEqual([false, true]);
  });

  it('a removal no call explains is still counted in the block the account counted it', async () => {
    const a = await anAccount([A, B, C]);
    const c = change(0n, 301);
    const payload = removalPayloadFor(a.sim.leafOf(C));
    await a.sim.as(a.sim.applying(A, c)).propose(payload);
    a.ran('propose');
    const id = a.sim.proposalId(payload, c.salt);
    await a.sim.as(B).approve(id);
    a.ran('approve');
    a.block(11);
    await a.sim.as(a.sim.applying(A, c)).removeSigner(a.sim.leafOf(C), id);
    a.ran('removeSignerAndSetThreshold', NO_RESULT);
    a.block(12);
    const read = await anchorsOf(a);
    /* RED WHEN: the time of the last removal is read from the calls, so a service chosen before it is still used. */
    expect([read.removals, read.lastRemoval]).toEqual([{}, at(12)]);
  });
});
