/** A fee added to a transaction its owner sends: what a payer must have, how long it is waited for, and until when the paid one lands. */
import { heldAsItIs } from 'vaults-core/midnight/fee-payer-stand-ins.test-support.js';
import { deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { FeeMayBeSetAside, FeeNotPaid, WalletFeeSponsor } from 'vaults-core/midnight/sponsor.js';
import { describe, expect, it, vi } from 'vitest';

import { aLaneThrough, aWalletTheFeePayerDrives } from '../server/company-vaults.test-support.js';
import { finishedUntil, inAnHour } from './a-finished-transaction.test-support.js';
import { HANDED_BACK_FOR_MS } from './handed-back-fee.js';

describe('ANY PAYER WITH ONE METHOD FILLS THE SEAT', () => {
  it('a payer that only adds a fee is enough to pay one, and is told nothing else', async () => {
    const payer: FeePayer = { addFeeToHandBack: async (tx) => ({ finalised: tx }) };
    const ledger = aLaneThrough(payer);
    const tx = finishedUntil(inAnHour());
    /* RED WHEN: the seat asks a payer for anything beyond adding the fee. */
    expect(await ledger.feeAddedTo('acc_1', 'a call', tx)).toEqual({ tx: tx.serialize(), submitBy: deadlineOf(tx) });
  });

  it('a payer that never answers is told busy at its own time, and one that waits its turn after is not held by it', async () => {
    let asked = 0;
    const payer: FeePayer = {
      answersWithinMs: 20,
      addFeeToHandBack: async (tx) => {
        asked += 1;
        return asked === 1 ? new Promise(() => undefined) : { finalised: tx };
      }
    };
    const ledger = aLaneThrough(payer);
    const tx = finishedUntil(inAnHour());
    /* RED WHEN: a payer that hangs keeps the person waiting, or is told as a refusal of their transaction. */
    await expect(ledger.feeAddedTo('acc_1', 'a call', tx)).rejects.toBeInstanceOf(FeeMayBeSetAside);
    /* RED WHEN: a payer that can add fees side by side is made to add them one at a time. */
    expect((await ledger.feeAddedTo('acc_1', 'a call', tx)).tx).toEqual(tx.serialize());
  });

  it('a payer that adds one fee at a time is never asked for a fee nobody waits for any more', async () => {
    const heard: unknown[] = [];
    let answer = (_: { finalised: unknown }): void => undefined;
    const payer: FeePayer = {
      oneAtATime: true,
      answersWithinMs: 20,
      addFeeToHandBack: (tx) => {
        heard.push(tx);
        return new Promise((resolve) => {
          answer = resolve;
        });
      }
    };
    const ledger = aLaneThrough(payer);
    const tx = finishedUntil(inAnHour());
    const both = [ledger.feeAddedTo('acc_1', 'first', tx), ledger.feeAddedTo('acc_2', 'second', tx)];
    await Promise.allSettled(both);
    answer({ finalised: tx });
    await new Promise((resolve) => setTimeout(resolve, 5));
    /* RED WHEN: a queued fee is taken after its person gave up, so DUST is set aside for nobody. */
    expect(heard).toHaveLength(1);
  });
});

describe('UNTIL WHEN THE PAID TRANSACTION LANDS IS READ FROM IT', () => {
  it("a fee is asked for no longer than the transaction's own life, and a short one", async () => {
    const asked: Date[] = [];
    const payer: FeePayer = {
      addFeeToHandBack: async (tx, ttl) => {
        asked.push(ttl);
        return { finalised: tx };
      }
    };
    const soon = new Date(Math.floor((Date.now() + 60_000) / 1000) * 1000);
    const ledger = aLaneThrough(payer);
    await ledger.feeAddedTo('acc_1', 'a call', finishedUntil(soon));
    /* RED WHEN: the fee outlives the call, so the person is held after their transaction can no longer land. */
    expect(asked[0]).toEqual(soon);
    const before = Date.now();
    await ledger.feeAddedTo('acc_1', 'a call', finishedUntil(inAnHour()));
    expect(asked[1]?.getTime()).toBeLessThanOrEqual(Date.now() + HANDED_BACK_FOR_MS);
    expect(asked[1]?.getTime()).toBeGreaterThanOrEqual(before + HANDED_BACK_FOR_MS);
  });

  it('a transaction past its deadline is not paid for, and an answer that is no transaction is refused', async () => {
    const payer: FeePayer = {
      addFeeToHandBack: vi.fn(async () => ({ finalised: { serialize: () => new Uint8Array([1]) } }))
    };
    const ledger = aLaneThrough(payer);
    await expect(ledger.feeAddedTo('acc_1', 'a call', finishedUntil(new Date(1000)))).rejects.toMatchObject({
      nothingWasSent: true
    });
    /* RED WHEN: a payer is asked for a fee on a transaction no block can take. */
    expect(payer.addFeeToHandBack).not.toHaveBeenCalled();
    /* RED WHEN: bytes the ledger cannot read are handed to the wallet as its paid transaction. */
    const unread = ledger.feeAddedTo('acc_1', 'a call', finishedUntil(inAnHour()));
    await expect(unread).rejects.toThrow(/could not be read/u);
    /* RED WHEN: DUST a payer set aside for an answer nobody could read is taken as free. */
    await expect(unread).rejects.toBeInstanceOf(FeeMayBeSetAside);
  });
});

describe("THIS APPLICATION'S OWN PAYER", () => {
  const own = (save?: () => Promise<void>) => {
    const heard: string[] = [];
    const wallet = aWalletTheFeePayerDrives({
      balance: async (tx) => ({ tx }),
      finalize: async () => finishedUntil(inAnHour()),
      handIn: async () => {
        heard.push('submit');
        return 'h1';
      },
      revert: async () => {
        heard.push('revert');
      }
    });
    const payer = new WalletFeeSponsor(wallet, { perTransaction: 1_000n }, undefined, undefined, undefined, {
      ...heldAsItIs,
      ...(save === undefined ? {} : { save })
    });
    return { ledger: aLaneThrough(payer), heard };
  };

  it('adds the fee, submits nothing, and writes its wallet down before the fee is handed out', async () => {
    let saved = 0;
    const { ledger, heard } = own(async () => {
      saved += 1;
    });
    await ledger.feeAddedTo('acc_1', 'a call', finishedUntil(inAnHour()));
    /* RED WHEN: a restart forgets which DUST a fee it handed out has set aside. */
    expect(saved).toBe(1);
    /* RED WHEN: the ledger submits what it was asked only to pay for, or lets its DUST go while it may land. */
    expect(heard).toEqual([]);
  });

  it('a wallet that could not be written down still hands its fee out', async () => {
    const { ledger } = own(async () => Promise.reject(new Error('the disk is full')));
    expect((await ledger.feeAddedTo('acc_1', 'a call', finishedUntil(inAnHour()))).submitBy).toBeGreaterThan(
      Date.now()
    );
  });

  it('a failure shows no project token of a node address, and keeps its class, mark and code', async () => {
    const at = 'could not reach wss://node.example.org/ws?project_id=SECRET123 in time';
    const message = 'could not reach wss://node.example.org/ws in time';
    const run = (e: Error) =>
      aLaneThrough({ addFeeToHandBack: async () => Promise.reject(e) })
        .feeAddedTo('acc_1', 'a call', finishedUntil(inAnHour()))
        .catch((thrown: unknown) => thrown);
    const refused = new FeeNotPaid(at);
    /* RED WHEN: a node address is shown with its query, or the error is wrapped and its class lost. */
    expect(await run(refused)).toBe(refused);
    expect(refused.message).toBe(message);
    expect(await run(new Error(at))).toMatchObject({ message, nothingWasSent: true, code: 'fee-not-paid' });
  });

  it('a failure whose words cannot be rewritten leaves as it is, with its mark and its code', async () => {
    const frozen = Object.freeze(new FeeNotPaid('could not reach the node in time'));
    /* RED WHEN: rewriting a frozen error throws one of its own, so a refusal that said nothing was sent loses its mark. */
    await expect(
      aLaneThrough({ addFeeToHandBack: async () => Promise.reject(frozen) }).feeAddedTo(
        'acc_1',
        'a call',
        finishedUntil(inAnHour())
      )
    ).rejects.toBe(frozen);
  });
});
