/** Every payment records a value from its leaf and one from its nonce (person, month, kind, occurrence), and either
 * repeated is refused: nobody is paid twice for one month. Read "the same person and month, at another amount" first. */
import { beforeEach, describe, expect, it } from 'vitest';

import { paymentsInAccountState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { paymentEntriesOf } from '../../packages/web-shared/src/payment-entries.js';
import {
  refuseWhatThisDeviceDidNotMake,
  type RunMadeHere
} from '../../packages/web-shared/src/what-this-device-made.js';
import { ledgerTokenOf } from '../../src/core/assets.js';
import { fromHex, type Hex, toHex } from '../../src/core/crypto.js';
import { alreadyPaidOf, alreadyPaidSentence } from '../../src/midnight/ledger.js';
import { type PayoutLeafInput, payoutLeafOf, sumTreeOfLeaves } from '../../src/midnight/payout-tree.js';
import { buildRun, type PaymentFacts } from '../../src/midnight/payout-tree.js';
import { vouchedFreshOf } from '../../src/midnight/record-tree.js';
import { type PayRecord, payRecordNonceOf } from '../../src/midnight/run-keys.js';
import { registryWithTestPrivateForms, TEST_TOKEN } from '../../src/testing/assets.js';
import { payeeFor, payFor } from '../../src/testing/payees.js';
import { vaultDetails } from '../../src/testing/vault-details.js';
import { pureCircuits } from '../managed/contract/index.js';
import {
  AccountSimulator,
  type Change,
  change,
  PAY_RECORD_KEY,
  payoutTreeOf,
  privateStateFor,
  rootOfTestLeaves,
  TEST_AMOUNT,
  TEST_TOKEN_BYTES
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);

const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);
const PAYROLL = new Uint8Array(32).fill(0xa1);
const TREASURY = new Uint8Array(32).fill(0xb2);
const TOKEN = new Uint8Array(32).fill(0x11);
const KEY: Hex = '3c'.repeat(32);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);

const SEPTEMBER: PayRecord = { person: 'emp_ada', month: '2026-09', kind: 'salary', occurrence: 0 };
const nonceOf = (r: PayRecord) => payRecordNonceOf(KEY, r);

/** One payment's leaf input: the vault's own details under a blinding, with the person-month nonce. */
const payment = (
  r: PayRecord,
  p: { recipient?: number; amount?: bigint; blinding?: number; form?: 'shielded' | 'unshielded' } = {}
): PayoutLeafInput => ({
  details: toHex(
    vaultDetails[p.form ?? 'shielded'](bytes(p.recipient ?? 0x21), TOKEN, p.amount ?? 5_000n, bytes(p.blinding ?? 0x31))
  ),
  nonce: nonceOf(r)
});

/** Raises and approves a run of `payments` for `vault`, and hands back what a payer needs. */
const approvedRun = async (sim: AccountSimulator, vault: Uint8Array, payments: PayoutLeafInput[], seed: number) => {
  await sim.adoptVault(vault, [A, B]);
  const c = change(0n, seed);
  const leaves = payments.map(payoutLeafOf);
  const root = rootOfTestLeaves(leaves);
  const payload = pureCircuits.runPayload(fromHex(root), BigInt(leaves.length), OPENS, CLOSES, 0n);
  await sim
    .as(carrying(sim, A, c))
    .proposeRun({ root: fromHex(root), payees: BigInt(leaves.length), from: OPENS, until: CLOSES, vault });
  const id = sim.proposalId(payload, c.salt, vault);
  await sim.as(carrying(sim, B, c)).approve(id);
  return { id, c, leaves, root };
};

const pathFor = (leaves: Hex[], i: number) =>
  sumTreeOfLeaves(
    leaves,
    leaves.map(() => TEST_AMOUNT),
    toHex(TEST_TOKEN_BYTES)
  ).pathFor(i);

/** Pays payee `i` of a run whose tree may be one `buildPayoutTree` would refuse. */
const pay = (
  sim: AccountSimulator,
  vault: Uint8Array,
  run: Awaited<ReturnType<typeof approvedRun>>,
  payments: PayoutLeafInput[],
  i: number
) => {
  /* The path is built over the raw leaves, so a run `buildPayoutTree` would refuse can still be driven at the account. */
  const path = pathFor(run.leaves, i);
  return sim.as(carrying(sim, A, run.c)).recordPaymentFromVault({
    proposal: run.id,
    vault,
    root: fromHex(run.root),
    payees: BigInt(run.leaves.length),
    from: OPENS,
    until: CLOSES,
    salt: run.c.salt,
    details: fromHex(payments[i]!.details),
    nonce: fromHex(payments[i]!.nonce),
    amount: TEST_AMOUNT,
    asset: TEST_TOKEN_BYTES,
    path
  });
};

/* A path over raw leaves, from the product's own sum tree, for runs `buildPayoutTree` refuses. */
const paidOnce = (sim: AccountSimulator, r: PayRecord) =>
  sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(nonceOf(r))));

describe('the chain records who was paid for which month', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
  });

  it("B' BOTH: a payment records its leaf AND its person and month - two values, never one", async () => {
    const payments = [payment(SEPTEMBER)];
    const run = await approvedRun(sim, PAYROLL, payments, 11);
    const before = sim.ledger.movements.size();
    await pay(sim, PAYROLL, run, payments, 0);
    /* RED WHEN recordPaymentFromVault stops writing the leaf's value (B' alone): the payslip page and the retry check read it. */
    expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(run.leaves[0]!)))).toBe(true);
    /* RED WHEN recordPaymentFromVault stops writing the nonce's value. */
    expect(paidOnce(sim, SEPTEMBER)).toBe(true);
    /* RED WHEN either value stops being written, or a third is added: the raise guard counts two per payment. */
    expect(sim.ledger.movements.size() - before).toBe(2n);
  });

  it('THE ONE THAT MATTERS: the same person and month, at another AMOUNT, is refused - from another run', async () => {
    const first = [payment(SEPTEMBER, { amount: 5_000n })];
    const run1 = await approvedRun(sim, PAYROLL, first, 11);
    await pay(sim, PAYROLL, run1, first, 0);

    const raise = [payment(SEPTEMBER, { amount: 6_500n, blinding: 0x32 })];
    const run2 = await approvedRun(sim, PAYROLL, raise, 12);
    expect(run2.leaves[0]).not.toBe(run1.leaves[0]);
    const before = sim.ledger.movements.size();
    /* RED WHEN recordPaymentFromVault stops refusing a recorded nonce: the leaf is new, so nothing else refuses it. */
    await expect(pay(sim, PAYROLL, run2, raise, 0)).rejects.toThrow(
      /this payee has already been paid this payment; to pay them again, make a new payment/
    );
    expect(sim.ledger.movements.size()).toBe(before);
  });

  it('...at another ADDRESS, and from another vault, is refused', async () => {
    const first = [payment(SEPTEMBER, { recipient: 0x21 })];
    const run1 = await approvedRun(sim, PAYROLL, first, 11);
    await pay(sim, PAYROLL, run1, first, 0);

    const moved = [payment(SEPTEMBER, { recipient: 0x22, blinding: 0x33 })];
    const run2 = await approvedRun(sim, TREASURY, moved, 13);
    await expect(pay(sim, TREASURY, run2, moved, 0)).rejects.toThrow(
      /this payee has already been paid this payment; to pay them again, make a new payment/
    );
  });

  it('...in the OTHER FORM, public rather than private, is refused', async () => {
    const first = [payment(SEPTEMBER, { form: 'shielded' })];
    const run1 = await approvedRun(sim, PAYROLL, first, 11);
    await pay(sim, PAYROLL, run1, first, 0);

    const publicly = [payment(SEPTEMBER, { form: 'unshielded', blinding: 0x34 })];
    const run2 = await approvedRun(sim, PAYROLL, publicly, 14);
    expect(run2.leaves[0]).not.toBe(run1.leaves[0]);
    await expect(pay(sim, PAYROLL, run2, publicly, 0)).rejects.toThrow(
      /this payee has already been paid this payment; to pay them again, make a new payment/
    );
  });

  it('...twice on ONE run, when the tree was built past the client that refuses it', async () => {
    const twice = [payment(SEPTEMBER, { amount: 5_000n }), payment(SEPTEMBER, { amount: 5_001n, blinding: 0x35 })];
    const run = await approvedRun(sim, PAYROLL, twice, 15);
    await pay(sim, PAYROLL, run, twice, 0);
    await expect(pay(sim, PAYROLL, run, twice, 1)).rejects.toThrow(
      /this payee has already been paid this payment; to pay them again, make a new payment/
    );
  });

  it('an identical payment is still refused as the payment already made, before the month is asked', async () => {
    const two = [payment(SEPTEMBER), payment(SEPTEMBER, { recipient: 2 })];
    const run = await approvedRun(sim, PAYROLL, two, 11);
    await pay(sim, PAYROLL, run, two, 0);
    await expect(pay(sim, PAYROLL, run, two, 0)).rejects.toThrow(/that payment has already been made/);
  });

  it('A NUMBERED EXTRA IS PAID: occurrence 1 after the first, and then refused a second time', async () => {
    const first = [payment(SEPTEMBER)];
    const run1 = await approvedRun(sim, PAYROLL, first, 11);
    await pay(sim, PAYROLL, run1, first, 0);

    const extra = { ...SEPTEMBER, occurrence: 1 };
    const topUp = [payment(extra, { amount: 750n, blinding: 0x36 })];
    const run2 = await approvedRun(sim, PAYROLL, topUp, 16);
    /* RED WHEN the occurrence stops changing the nonce, or the account refuses more than the one value. */
    await pay(sim, PAYROLL, run2, topUp, 0);
    expect(paidOnce(sim, extra)).toBe(true);

    const again = [payment(extra, { amount: 750n, blinding: 0x37 })];
    const run3 = await approvedRun(sim, PAYROLL, again, 17);
    await expect(pay(sim, PAYROLL, run3, again, 0)).rejects.toThrow(
      /this payee has already been paid this payment; to pay them again, make a new payment/
    );
  });

  it('another month, another person and another kind are other records, and are paid', async () => {
    const first = [payment(SEPTEMBER)];
    await pay(sim, PAYROLL, await approvedRun(sim, PAYROLL, first, 11), first, 0);
    for (const [i, r] of [
      { ...SEPTEMBER, month: '2026-10' },
      { ...SEPTEMBER, person: 'emp_bo' },
      { ...SEPTEMBER, kind: 'bonus' }
    ].entries()) {
      const p = [payment(r, { blinding: 0x40 + i })];
      await pay(sim, PAYROLL, await approvedRun(sim, PAYROLL, p, 20 + i), p, 0);
      expect(paidOnce(sim, r)).toBe(true);
    }
  });
});

describe('what the client refuses before anybody signs, and what the approving device can say', () => {
  it('buildPayoutTree refuses two payees sharing a nonce, even when their leaves differ', () => {
    const twice = [payment(SEPTEMBER, { amount: 5_000n }), payment(SEPTEMBER, { amount: 5_001n, blinding: 0x35 })];
    expect(payoutLeafOf(twice[0]!)).not.toBe(payoutLeafOf(twice[1]!));
    /* RED WHEN the tree builder compares only leaves: the run is approved and the second payee is refused on chain. */
    expect(() => payoutTreeOf(twice)).toThrow(
      /payees 1 and 2 on this run are the same person, paid for the same month/
    );
    /* Its control: the same two at different occurrences build. */
    expect(() => payoutTreeOf([twice[0]!, payment({ ...SEPTEMBER, occurrence: 1 }, { blinding: 0x35 })])).not.toThrow();
  });

  it("THE DEVICE'S CHECK: from one read of the account and the key, who is already recorded as paid for the month", async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    const first = [payment(SEPTEMBER)];
    await pay(sim, PAYROLL, await approvedRun(sim, PAYROLL, first, 11), first, 0);
    const extra = { ...SEPTEMBER, occurrence: 1 };
    const topUp = [payment(extra, { blinding: 0x36 })];
    await pay(sim, PAYROLL, await approvedRun(sim, PAYROLL, topUp, 16), topUp, 0);

    const has = (nonce: Hex) => sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(nonce)));
    const [ada, bo, adaAgain] = alreadyPaidOf(has, KEY, [
      { person: 'emp_ada', month: '2026-09', kind: 'salary', occurrence: 2 },
      { person: 'emp_bo', month: '2026-09', kind: 'salary', occurrence: 0 },
      { person: 'emp_ada', month: '2026-09', kind: 'salary', occurrence: 1 }
    ]);
    /* RED WHEN the check reads another key, month or kind than the payments were derived under. */
    expect(ada!.paid).toEqual([0, 1]);
    expect(ada!.refused).toBe(false);
    expect(bo!.paid).toEqual([]);
    /* RED WHEN the check stops saying the run pays an occurrence the chain already holds. */
    expect(adaAgain!.refused).toBe(true);

    /* The words never say more than the chain can: recorded on chain as paid. */
    expect(alreadyPaidSentence(ada!, 'Ada')).toBe(
      'Ada: salary for September 2026 is recorded on chain as paid (the regular payment and extra 1).'
    );
    expect(alreadyPaidSentence(adaAgain!, 'Ada')).toBe(
      'Ada: salary for September 2026 is recorded on chain as paid (the regular payment and extra 1). ' +
        'This run pays extra 1 again. The chain will refuse that one payment.'
    );
    expect(alreadyPaidSentence(bo!, 'Bo')).toBeNull();
    /* An occurrence at or past how many it asks about is still asked about. RED WHEN the scan stops
       at the default count and never reaches the occurrence this run pays. */
    const [late] = alreadyPaidOf(has, KEY, [{ person: 'emp_ada', month: '2026-09', kind: 'salary', occurrence: 1 }], 1);
    expect(late!.paid).toEqual([0, 1]);
    expect(late!.refused).toBe(true);
    /* A different key sees nothing: the check is only as good as the key it is given. */
    expect(
      alreadyPaidOf(has, '77'.repeat(32), [{ person: 'emp_ada', month: '2026-09', kind: 'salary' }])[0]!.paid
    ).toEqual([]);
  });

  it('ON THE CHAIN: ONCE A PAYEE OF ONE RUN IS PAID, AN APPROVING DEVICE REFUSES A SECOND RUN PAYING THEM FOR THAT MONTH', async () => {
    const sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    /* The company's pay-record key: the one the account was founded with, its epoch 0. */
    const payKey = toHex(PAY_RECORD_KEY);
    await sim.adoptVault(PAYROLL, [A, B]);

    /* Two people paid for September, the way an approving device makes each run again. */
    const facts: PaymentFacts[] = [0, 1].map((i) => ({
      payee: payeeFor(`c${i + 1}`.repeat(32), 'undeployed'),
      token: ledgerTokenOf(TEST_TOKEN, 'shielded', registryWithTestPrivateForms()),
      amount: BigInt(200 + i)
    }));
    const records = payFor(facts, { key: payKey, people: ['emp_ada', 'emp_bo'], month: '2026-09' });
    const runOf = (runId: string, salt: number) => {
      const identity = { accountId: 'acc_1', runId, payKeyEpoch: 0 };
      const run = buildRun(identity, facts, vaultDetails, records, TEST_TOKEN);
      /* Raised as every device raises a run of its own: over no leg and the fresh half made from what its proposal seals beside the salt. */
      const vouched = {
        head: '1a'.repeat(32) as Hex,
        r: toHex(Uint8Array.from({ length: 32 }, (_, j) => (salt * 7 + j) & 0xff)) as Hex,
        checkedHere: true
      };
      const fresh = vouchedFreshOf(vouched.head, vouched.r);
      const made: RunMadeHere = {
        kind: 'payroll',
        payKeys: [payKey],
        identity,
        facts,
        records: records.records,
        asset: TEST_TOKEN,
        opensAt: String(OPENS),
        closesAt: String(CLOSES),
        required: '0'
      };
      const c = { ...change(0n, salt), salt: pureCircuits.retrySaltOf(new Uint8Array(32), fromHex(fresh)) };
      return {
        run,
        made,
        c,
        vouched,
        payload: pureCircuits.runPayload(fromHex(run.tree.root), run.tree.payees, OPENS, CLOSES, 0n)
      };
    };
    const raised = async (r: ReturnType<typeof runOf>) => {
      await sim.as(carrying(sim, A, r.c)).proposeRun({
        root: fromHex(r.run.tree.root),
        payees: r.run.tree.payees,
        from: OPENS,
        until: CLOSES,
        vault: PAYROLL
      });
      return sim.proposalId(r.payload, r.c.salt, PAYROLL);
    };
    /* What the approving person's own wallet reads off the account's state: the wallet's own parser, over the chain's bytes. */
    const walletRead = (made: RunMadeHere): RunMadeHere => {
      const asked = paymentEntriesOf(made, pureCircuits.paidOnceOf);
      const read = paymentsInAccountState(sim.ledger, asked);
      return {
        ...made,
        wallet: {
          payKeyCommitments: [...read.payKeyCommitments],
          asked,
          held: [...read.held],
          heldBefore: [...read.heldBefore],
          openRounds: [...read.openRounds],
          entries: read.entries
        }
      };
    };
    const check = (r: ReturnType<typeof runOf>, id: Uint8Array) => () =>
      refuseWhatThisDeviceDidNotMake(
        {
          runPayload: pureCircuits.runPayload,
          vaultDetails,
          payKeyCommitmentOf: pureCircuits.payKeyCommitmentOf,
          retrySaltOf: pureCircuits.retrySaltOf
        },
        {
          chainId: toHex(id),
          digest: toHex(r.payload),
          salt: toHex(r.c.salt),
          vouched: r.vouched,
          made: walletRead(r.made)
        },
        sim.ledger,
        'approve'
      );

    const first = runOf('run_sep:leg', 62);
    const firstId = await raised(first);
    /* The control: the chain has paid nobody, so the first run is approved as made again. */
    expect(check(first, firstId)).not.toThrow();
    for (const who of [B]) await sim.as(carrying(sim, who, first.c)).approve(firstId);
    const second = runOf('run_sep_again:leg', 63);
    const secondId = await raised(second);
    /* Another run, made again with leaves of its own, for the same people and month: nobody is paid yet, so it is not refused. */
    expect(second.run.tree.leaves[0]).not.toBe(first.run.tree.leaves[0]);
    expect(check(second, secondId)).not.toThrow();

    /* The first run pays Ada on the chain. */
    await sim.as(carrying(sim, A, first.c)).recordPaymentFromVault({
      proposal: firstId,
      vault: PAYROLL,
      root: fromHex(first.run.tree.root),
      payees: first.run.tree.payees,
      from: OPENS,
      until: CLOSES,
      salt: first.c.salt,
      details: fromHex(first.run.payments[0]!.details),
      nonce: fromHex(first.run.payments[0]!.nonce),
      amount: facts[0]!.amount,
      asset: fromHex(first.run.tree.asset),
      path: first.run.tree.pathFor(0)
    });
    expect(
      sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(payRecordNonceOf(payKey, records.records[0]!))))
    ).toBe(true);
    /* RED WHEN: the wallet's read of the account counts other than every entry its record of payments holds - here the two Ada's payment left - or misses a round it holds open. */
    const read = walletRead(second.made).wallet!;
    expect(read.entries).toBe(Number(sim.ledger.movements.size()));
    expect(read.entries).toBe(2);
    expect(read.openRounds).toEqual(expect.arrayContaining([toHex(secondId)]));
    /* RED WHEN: the approving device does not read the chain's record of who was paid for the month, so a second run paying Ada for September is approved. */
    expect(check(second, secondId)).toThrow(/This run pays somebody already recorded as paid for 2026-09/u);
  });
});
