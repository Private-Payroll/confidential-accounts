/* The seat an invitation took, read in the page's worker from the account's own history, never from the company's
 * service: the leaf its one `seatInvited` call put in, read from that call's own transaction. */
import type * as runtime from '@midnight-ntwrk/compact-runtime';
import type { ContractHistory, ContractHistoryEntry } from 'vaults-core/midnight/contract-history.js';
import { SEAT_READ_STOP } from 'vaults-web-shared/seat-not-read-on-the-chain.js';
import { answeredTo, workerDepsWith } from 'vaults-web-shared/testing/a-worker-built-with-only-what-a-test-hands-it.js';
import { answerVaultAsk } from 'vaults-web-shared/vault-worker-entry.js';
import { describe, expect, it } from 'vitest';

import { ledgerReading, readUnproven } from './a-ledger-reading-unproven-transactions.js';
import {
  AccountSimulator,
  change,
  invitedAddressFor,
  invitePayloadFor,
  leafOfDevice,
  privateStateFor,
  transactionOfCalls
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const INDEXER = {
  indexerUri: 'https://indexer.example/api/v4/graphql',
  indexerWsUri: 'wss://indexer.example/api/v4/graphql/ws'
};
const stateOf = (sim: AccountSimulator): Uint8Array => sim.contractStateForCall.serialize();
const unprovenLedger = ledgerReading((_form, raw) => readUnproven(raw));
const historyOver = (steps: ContractHistoryEntry[]): ContractHistory => ({
  latest: async () => steps.at(-1)!.transaction,
  of: async () => [...steps]
});

/** The seat each of `proposals` took, as the worker reads it from `history` through `ledger`. */
const seatsIn = async (
  history: ContractHistory,
  proposals: readonly string[],
  account: string,
  indexer: typeof INDEXER,
  ledger = unprovenLedger
) =>
  answeredTo(
    await answerVaultAsk(async () => workerDepsWith({ ledger, historyAt: () => history }), {
      id: 1,
      network: 'undeployed',
      ask: 'invited-seats',
      account,
      indexer,
      proposals
    }),
    'invited-seats'
  ).seats;

/* The worker keeps a history by its indexer, account and latest transaction, so another history is asked at another indexer. */
const seatsAsked = (history: ContractHistory, proposals: readonly string[], account: string, indexer = INDEXER) =>
  seatsIn(history, proposals, account, indexer);

/** The account's history as the indexer serves it: each call in a transaction of its own, every step of a block carrying the block's last state. */
const historyOf = (sim: AccountSimulator) => {
  const steps: ContractHistoryEntry[] = [];
  let pending: { readonly entryPoint: string; readonly call: runtime.CallProofData; readonly succeeded: boolean }[] =
    [];
  steps.push({
    kind: 'deploy',
    transaction: '00'.repeat(32),
    state: stateOf(sim),
    block: { height: 10, at: 1_800_000_000_010 },
    succeeded: true
  });
  return {
    steps,
    ran: (entryPoint: string, succeeded = true) => {
      pending.push({ entryPoint, call: sim.lastCall, succeeded });
    },
    block: (height: number) => {
      const state = stateOf(sim);
      pending.forEach((c, i) =>
        steps.push({
          kind: 'call',
          transaction: `${height}${i}`.padStart(64, '0'),
          entryPoint: c.entryPoint,
          state,
          block: { height, at: 1_800_000_000_000 + height },
          succeeded: c.succeeded,
          raw: transactionOfCalls([{ call: c.call, entryPoint: c.entryPoint }])
        })
      );
      pending = [];
    },
    history: (): ContractHistory => historyOver(steps)
  };
};

/** An invitation of `n`'s address, raised by A and approved by B: its id, and how `n`'s wallet takes the seat. */
const anInvitation = async (sim: AccountSimulator, h: ReturnType<typeof historyOf>, n: number, seed: number) => {
  const who = privateStateFor(n);
  const c = change(0n, seed);
  const invite = invitedAddressFor(who);
  const payload = invitePayloadFor(who, invite);
  await sim.as(sim.applying(A, c)).propose(payload);
  h.ran('propose');
  const id = sim.proposalId(payload, c.salt);
  await sim.as(B).approve(id);
  h.ran('approve');
  return {
    id,
    leaf: hex(leafOfDevice(who)),
    take: async () => {
      await sim.seatInvited(id, { ...who, invite, proposalSalt: c.salt });
      h.ran('seatInvited');
    }
  };
};

describe("THE SEAT AN INVITATION TOOK, READ FROM THE ACCOUNT'S HISTORY IN THE WORKER", () => {
  it('each invitation reads the one leaf its own seatInvited call put in, whatever else closed in that block; none where no call took it', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const h = historyOf(sim);
    const dee = await anInvitation(sim, h, 3, 801);
    const eve = await anInvitation(sim, h, 4, 802);
    const fay = await anInvitation(sim, h, 5, 803);
    const gus = await anInvitation(sim, h, 6, 804);
    const hal = await anInvitation(sim, h, 7, 805);
    const ivy = await anInvitation(sim, h, 8, 806);
    h.block(11);
    await dee.take();
    h.block(12);
    await eve.take();
    await fay.take();
    h.block(13);
    /* One block: hal's invitation is withdrawn, and ivy takes hers. */
    await sim.as(A).cancel(hal.id);
    h.ran('cancel');
    await ivy.take();
    h.block(14);
    const seats = await seatsAsked(
      h.history(),
      [dee.id, eve.id, fay.id, gus.id, hal.id, ivy.id].map((id) => hex(id).toUpperCase()),
      sim.address
    );
    /* RED WHEN: the seat an invitation took is not the one leaf its seatInvited put in. */
    expect(seats[hex(dee.id)]).toBe(dee.leaf);
    /* RED WHEN: two invitations taken in one block read no seat, so both wallets may be invited again and neither person is ever admitted. */
    expect(seats[hex(eve.id)]).toBe(eve.leaf);
    expect(seats[hex(fay.id)]).toBe(fay.leaf);
    /* RED WHEN: an invitation not yet taken is given a seat. */
    expect(seats[hex(gus.id)]).toBeNull();
    /* RED WHEN: an invitation withdrawn in the block where another was taken is given that other's seat. */
    expect(seats[hex(hal.id)]).toBeNull();
    /* RED WHEN: a seat taken in a block where another proposal was withdrawn reads no seat, so that wallet may be invited again. */
    expect(seats[hex(ivy.id)]).toBe(ivy.leaf);
  });

  it('a seating call that failed takes no seat, and a seating step whose transaction was not served is a read refused, never no seat', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const h = historyOf(sim);
    const jo = await anInvitation(sim, h, 3, 811);
    h.block(11);
    await jo.take();
    h.block(12);
    const failed = h.steps.map((x) => (x.entryPoint === 'seatInvited' ? { ...x, succeeded: false } : x));
    const asFailed = await seatsAsked(historyOver(failed), [hex(jo.id)], sim.address, {
      indexerUri: 'https://failed.example/api',
      indexerWsUri: 'wss://failed.example/ws'
    });
    /* RED WHEN: a seating whose transaction failed is read as a seat taken. */
    expect(asFailed[hex(jo.id)]).toBeNull();
    const bare: ContractHistoryEntry[] = h.steps.map((x) =>
      x.entryPoint === 'seatInvited' ? { ...x, raw: undefined } : x
    );
    /* RED WHEN: a seating the device cannot read is answered as no seat, so the wallet seated there may be invited again. */
    await expect(
      seatsAsked(historyOver(bare), [hex(jo.id)], sim.address, {
        indexerUri: 'https://bare.example/api',
        indexerWsUri: 'wss://bare.example/ws'
      })
    ).rejects.toThrow(/served without its transaction/);
  });

  it('two seatings in one transaction each read their own leaf; a seating step whose transaction shows no seating is a read refused', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const h = historyOf(sim);
    const kim = await anInvitation(sim, h, 3, 821);
    const lou = await anInvitation(sim, h, 4, 822);
    h.block(11);
    await kim.take();
    const first = sim.lastCall;
    await lou.take();
    const both = transactionOfCalls([
      { call: first, entryPoint: 'seatInvited' },
      { call: sim.lastCall, entryPoint: 'seatInvited' }
    ]);
    const state = stateOf(sim);
    const steps: ContractHistoryEntry[] = [
      ...h.steps,
      ...['seatInvited', 'seatInvited'].map((entryPoint) => ({
        kind: 'call' as const,
        transaction: '12'.padStart(64, '0'),
        entryPoint,
        state,
        block: { height: 12, at: 1_800_000_000_012 },
        succeeded: true,
        raw: both
      }))
    ];
    const seats = await seatsAsked(historyOver(steps), [hex(kim.id), hex(lou.id)], sim.address, {
      indexerUri: 'https://one.example/api',
      indexerWsUri: 'wss://one.example/ws'
    });
    /* RED WHEN: only one call of a transaction is read, so the other invitation in it reads no seat and its wallet may be invited again. */
    expect([seats[hex(kim.id)], seats[hex(lou.id)]]).toEqual([kim.leaf, lou.leaf]);
    const drifted = h.steps.map((x) => (x.entryPoint === 'approve' ? { ...x, entryPoint: 'seatInvited' } : x));
    /* RED WHEN: a step the history names a seating, whose transaction holds no seating, is passed over as no seat. */
    await expect(
      seatsAsked(historyOver(drifted), [hex(kim.id)], sim.address, {
        indexerUri: 'https://drift.example/api',
        indexerWsUri: 'wss://drift.example/ws'
      })
    ).rejects.toThrow(/does not show one invitation and one seat/);
    /* RED WHEN: a seating no reading again can settle is told by the name of a read not made, so every reader tells the person to read again. */
    await expect(
      seatsAsked(historyOver(drifted), [hex(kim.id)], sim.address, {
        indexerUri: 'https://drift2.example/api',
        indexerWsUri: 'wss://drift2.example/ws'
      })
    ).rejects.toMatchObject({ name: SEAT_READ_STOP.refused });
  });

  it('asked again over the same history, the worker answers from the seatings it kept and decodes no transaction again', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const h = historyOf(sim);
    const mia = await anInvitation(sim, h, 3, 831);
    const ned = await anInvitation(sim, h, 4, 832);
    h.block(11);
    await mia.take();
    await ned.take();
    h.block(12);
    let decoded = 0;
    const counting = ledgerReading((_form, raw) => {
      decoded += 1;
      return readUnproven(raw);
    });
    const indexer = { indexerUri: 'https://kept.example/api', indexerWsUri: 'wss://kept.example/ws' };
    const ask = (proposals: readonly string[]) => seatsIn(h.history(), proposals, sim.address, indexer, counting);
    expect(await ask([hex(mia.id)])).toEqual({ [hex(mia.id)]: mia.leaf });
    const first = decoded;
    expect(first).toBeGreaterThan(0);
    /* RED WHEN: every ask decodes every call transaction of the history again, though the history has not moved. */
    expect(await ask([hex(ned.id)])).toEqual({ [hex(ned.id)]: ned.leaf });
    expect(decoded).toBe(first);
    /* Once the account acts again, the history is read again and its seatings with it. */
    await sim.as(A).propose(invitePayloadFor(privateStateFor(5), invitedAddressFor(privateStateFor(5))));
    h.ran('propose');
    h.block(13);
    expect(await ask([hex(mia.id), hex(ned.id)])).toEqual({ [hex(mia.id)]: mia.leaf, [hex(ned.id)]: ned.leaf });
    expect(decoded).toBeGreaterThan(first);
  });

  it('an invitation withdrawn and raised again under its own salt is read at the seat it took the second time', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(1_800_000_000);
    const h = historyOf(sim);
    const who = privateStateFor(9);
    const c = change(0n, 901);
    const invite = invitedAddressFor(who);
    const payload = invitePayloadFor(who, invite);
    await sim.as(sim.applying(A, c)).propose(payload);
    h.ran('propose');
    const id = sim.proposalId(payload, c.salt);
    h.block(11);
    await sim.as(A).cancel(id);
    h.ran('cancel');
    h.block(12);
    await sim.as(sim.applying(A, c)).propose(payload);
    h.ran('propose');
    await sim.as(B).approve(id);
    h.ran('approve');
    h.block(13);
    await sim.seatInvited(id, { ...who, invite, proposalSalt: c.salt });
    h.ran('seatInvited');
    h.block(14);
    const seats = await seatsAsked(h.history(), [hex(id)], sim.address);
    /* RED WHEN: the history is read only to the proposal's first close, so a seat taken after it was raised again reads none. */
    expect(seats[hex(id)]).toBe(hex(leafOfDevice(who)));
  });
});
