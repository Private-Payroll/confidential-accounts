// An approved leg is paid by one loop over the plan's steps, by kind: what the device makes, the charge, the raiser's
// check and the step functions are module stand-ins that record what they were handed; the pool is real.
import { pureCircuits } from 'vaults-contracts/account';
import { newWrappingKeypair } from 'vaults-core/core/crypto.js';
import type * as paymentPlanModule from 'vaults-core/midnight/payment-plan.js';
import type {
  PrivatePaymentOnTheWire,
  PrivatePaymentOrderOnTheWire
} from 'vaults-core/midnight/private-payment-wire.js';
import type { WireRecord } from 'vaults-core/midnight/sealed-record-wire.js';
import type { Note } from 'vaults-core/midnight/vault-notes.js';
import { MemorySealedPoolStore, SealedNotePool } from 'vaults-core/midnight/vault-pool.js';
import { bodyField, bodyList } from 'vaults-core/testing/answer-body.js';
import { vaultDetails } from 'vaults-core/testing/vault-details.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { recordsServing } from './a-company-after-a-key-change.test-support.js';
import { messageOf } from './company-view.test-support.js';
import type { LegHere, LegPaid, LegStepSent } from './leg-paid-here.js';
import type * as vaultNotesHereModule from './vault-notes-here.js';
import { inFlightInMemory, legDoorsServing } from './vault-operation.test-support.js';
import type * as vaultPayPrivatelyAndMergeModule from './vault-pay-privately-and-merge.js';
import type { PaymentInFlight } from './vault-payment-in-flight.js';
import type * as vaultPublicPayoutModule from './vault-public-payout.js';

/* The leg's token and vault, read by the module stand-ins below as well as by the cases. */
const { TOKEN, VAULT } = vi.hoisted(() => ({ TOKEN: 'ab'.repeat(32), VAULT: 'a1'.repeat(32) }));
const calls: string[] = [];
let order: PrivatePaymentOrderOnTheWire;
let paidOnTheAccount = new Set<number>();
let moveOnce: string | null = null;
/* What the record holds after the notes move: a stand-in for a step another device sent first. */
let movedTo: { nonce: string; value: bigint }[] | null = null;
/*
 * How many more times the notes move under a step. It is a limited number, so a leg that went on planning without end
 * would still finish the test and fail it.
 */
let movesEveryTime = 0;
let unnamed = new Set<number>();
/* The account's read of who is paid lags behind: a payment sent is not shown on it yet. */
let accountLags = false;
let poolOf: ((notes: { nonce: string; value: bigint }[]) => Promise<void>) | null = null;
/*
 * What the vault's record holds once it has been rebuilt from the chain, before the leg is planned; null when the
 * rebuild changes nothing.
 */
let rebuiltTo: { nonce: string; value: bigint }[] | null = null;
let rebuilds = 0;
/*
 * The index of the payment that stops the leg: its send throws as one that may have gone through and has not been seen
 * yet.
 */
let stopsAt: number | null = null;
/** What this browser keeps of an earlier step. */
let keptStep: PaymentInFlight | null = null;
/*
 * Whether the earlier step kept in this browser turns out to be over when it is asked about, so that it is not sent
 * again.
 */
let keptStepWasOver = false;
/*
 * Whether the earlier step kept in this browser may still land, as asked when the vault is found short of money for the
 * leg.
 */
let stillOnItsWay = false;
/*
 * The people the account already shows as paid at the moment their payment is about to be made, although the run as it
 * was read still owed them.
 */
let foundPaid = new Set<number>();
vi.mock('./payments-made-here.js', () => ({
  legToPayHere: async () => ({
    order: {
      ...order,
      required: '2',
      payments: order.payments.map((p) => ({ ...p, paid: paidOnTheAccount.has(p.index) }))
    },
    proposalId: 'prp_theLegAAAAAA'
  })
}));
/* Where the run stands under its vault's policy, as the charge answers it; every charge asked is kept, with what it was handed. */
let charging: 'no-policy' | 'already-charged' | 'charged' | 'refused' = 'no-policy';
const charges: { proposalId: string; required: string | undefined; vault: string }[] = [];
vi.mock('./run-charged-here.js', () => ({
  chargeTheRunHere: async (_d: unknown, run: { order: { vault: string; required?: string }; proposalId: string }) => {
    charges.push({ proposalId: run.proposalId, required: run.order.required, vault: run.order.vault });
    calls.push(`charge ${charging}`);
    if (charging === 'refused')
      throw new Error('this run would take the vault past its limit for the period. Nothing was sent.');
    return charging === 'charged' ? { state: 'charged', spentBefore: 700n } : { state: charging };
  }
}));
vi.mock('./vault-notes-here.js', async (real) => {
  const actual = await real<typeof vaultNotesHereModule>();
  return {
    ...actual,
    vaultNotesHere: async () => {
      rebuilds += 1;
      if (rebuiltTo !== null) await poolOf!(rebuiltTo);
      return { of: rebuiltTo === null ? 'as-filed' : 'filed', notes: [], unexplained: 0, said: [] };
    }
  };
});
vi.mock('./vault-pay-privately-and-merge.js', async (real) => {
  const actual = await real<typeof vaultPayPrivatelyAndMergeModule>();
  const { PaymentNotYetSeen, PaymentStillInFlight } = await import('./vault-payment-in-flight.js');
  const { PersonPaidAlready } = await import('./line-paid-here.js');
  const coin = (nonce: string, value: bigint) => ({ nonce, token: TOKEN, value: value.toString() });
  return {
    ...actual,
    keptStepEnded: async (_d: unknown, _v: string, kept: PaymentInFlight, of: PrivatePaymentOrderOnTheWire) => {
      keptStep = null;
      const notes = [kept.spent, ...(kept.further ?? [])];
      const to = of.payments.find((p) => p.leaf === kept.pays?.leaf);
      const what = to === undefined ? `merge of ${notes.length}` : `payment to ${to.index}`;
      calls.push(`kept ${what} ${keptStepWasOver ? 'was over' : 'sent again'}`);
      if (keptStepWasOver) return null;
      if (to !== undefined) paidOnTheAccount.add(to.index);
      const value = notes.reduce((t, n) => t + BigInt(n.value), 0n);
      const change = to === undefined ? coin('e7'.repeat(32), value) : null;
      return { transactionHash: 'dd'.repeat(32), change, seenAs: 'its-own-transaction' };
    },
    nothingStillOnItsWay: async (_d: unknown, _v: string, of: PrivatePaymentOrderOnTheWire) => {
      calls.push('asked what is on its way');
      if (stillOnItsWay)
        throw new PaymentStillInFlight(VAULT, 1_760_000_000_000, undefined, {
          named: `one beside ${of.proposal.slice(0, 2)}`
        });
      keptStep = null;
    },
    mergeNotesInCompanyVault: async (_d: unknown, i: { notes: { nonce: string; value: string }[] }) => {
      calls.push(`merge ${i.notes.map((n) => `${n.nonce.slice(0, 2)}:${n.value}`).join('+')}`);
      const value = i.notes.reduce((t, n) => t + BigInt(n.value), 0n);
      return {
        transactionHash: 'dc'.repeat(32),
        spent: i.notes.map((n) => n.nonce),
        kept: coin('e7'.repeat(32), value),
        seenAs: 'its-own-transaction'
      };
    },
    payPrivatelyFromCompanyVault: async (
      _d: unknown,
      i: { payment: PrivatePaymentOnTheWire; notes: { nonce: string; value: string }[] }
    ) => {
      if (foundPaid.has(i.payment.index)) {
        calls.push(`found ${i.payment.index} paid`);
        throw new PersonPaidAlready(VAULT, i.payment.leaf);
      }
      if (movesEveryTime-- > 0 || (moveOnce !== null && i.notes.some((n) => n.nonce === moveOnce))) {
        moveOnce = null;
        calls.push(`moved under ${i.payment.index}`);
        if (movedTo !== null) await poolOf!(movedTo);
        throw new actual.NotesMovedUnderAStep(
          "the chain no longer holds a note this vault's record would spend for this payment"
        );
      }
      calls.push(
        `pay ${i.payment.index} ${i.payment.amount} from ${i.notes.map((n) => `${n.nonce.slice(0, 2)}:${n.value}`).join('+')}`
      );
      if (stopsAt === i.payment.index) throw new PaymentNotYetSeen(VAULT, 'the wallet stopped waiting');
      if (!accountLags) paidOnTheAccount.add(i.payment.index);
      const left = i.notes.reduce((t, n) => t + BigInt(n.value), 0n) - BigInt(i.payment.amount);
      const named = !unnamed.has(i.payment.index);
      return {
        transactionHash: named ? 'dd'.repeat(32) : '',
        spent: i.notes[0]!.nonce,
        change: left === 0n ? null : coin(`c${i.payment.index}`.padEnd(64, '0'), left),
        seenAs: named ? 'its-own-transaction' : 'by-what-it-left'
      };
    }
  };
});
vi.mock('./vault-public-payout.js', async (real) => {
  const actual = await real<typeof vaultPublicPayoutModule>();
  return {
    ...actual,
    payPubliclyFromCompanyVault: async (_d: unknown, i: { payment: PrivatePaymentOnTheWire }) => {
      if (foundPaid.has(i.payment.index)) {
        const { PersonPaidAlready } = await import('./line-paid-here.js');
        throw new PersonPaidAlready(VAULT, i.payment.leaf);
      }
      calls.push(`pay publicly ${i.payment.index} ${i.payment.amount}`);
      if (stopsAt === i.payment.index) throw new actual.PublicPaymentNotYetSeen(VAULT);
      paidOnTheAccount.add(i.payment.index);
    }
  };
});
/* Who raised the run's proposal, as a staying device asks before each payment: a seat whose removal is raised, where a test says so. */
let raisedByALeaver = false;
/* Whether each such ask is written into `calls`, where a test watches its place among the payments. */
let askedInCalls = false;
vi.mock('./seats-leaving-here.js', () => ({
  refuseARunALeaverRaisedHere: async (_r: unknown, _a: string, _k: unknown, proposalId: string) => {
    if (askedInCalls) calls.push(`who raised ${proposalId}`);
    if (raisedByALeaver) throw new Error('This was raised by a signer whose removal is raised. Nothing was sent.');
  }
}));
/* The run planner, the real one; a test may hand the plan it answers, and every input it was asked with is kept. */
let planned: Parameters<typeof paymentPlanModule.planRun>[0][] = [];
let planAnswer: unknown = null;
vi.mock('vaults-core/midnight/payment-plan.js', async (real) => {
  const actual = await real<typeof paymentPlanModule>();
  return {
    ...actual,
    planRun: (i: Parameters<typeof actual.planRun>[0]) => {
      planned.push(i);
      return planAnswer ?? actual.planRun(i);
    }
  };
});
const { payAnApprovedLeg, LegNotPayable, LegStopped } = await import('./leg-paid-here.js');
type Leg = LegHere;
type Paid = LegPaid;
type StepSent = LegStepSent;

const wrapping = newWrappingKeypair();
const signers = async () => [{ id: 'ada', wrappingPublicKey: wrapping.publicKey }];
const aPayment = (
  index: number,
  amount: number,
  kind: 'shielded' | 'unshielded' = 'shielded'
): PrivatePaymentOnTheWire => ({
  index,
  kind,
  payee: `addr_${index}`,
  token: TOKEN,
  amount: String(amount),
  blinding: '0b'.repeat(32),
  nonce: `${index}`.padStart(2, '0').repeat(32),
  leaf: '0d'.repeat(32),
  path: [],
  paid: false
});
const anOrder = (
  payments: PrivatePaymentOnTheWire[],
  form: 'shielded' | 'unshielded' = 'shielded'
): PrivatePaymentOrderOnTheWire => ({
  asset: TOKEN,
  form,
  symbol: 'T',
  vault: VAULT,
  proposal: '0f'.repeat(32),
  salt: '5a'.repeat(32),
  root: '9a'.repeat(32),
  payees: String(payments.length),
  opensAt: '0',
  closesAt: '9',
  payments
});
const aVault = async (notes: { nonce: string; value: bigint }[]) => {
  const kept = new Map<WireRecord, MemorySealedPoolStore>();
  const records = (r: WireRecord) => kept.get(r) ?? kept.set(r, new MemorySealedPoolStore()).get(r)!;
  const pool = () => new SealedNotePool(records('pool'), { signerId: 'ada', wrappingSecret: wrapping.secret }, signers);
  const asNotes = (ns: { nonce: string; value: bigint }[]): Note[] =>
    ns.map((n) => ({ nonce: n.nonce, token: TOKEN, value: n.value, createdIn: '0e'.repeat(32) }));
  await pool().create(VAULT, { notes: asNotes(notes) });
  poolOf = async (ns) => {
    const now = await pool().load(VAULT);
    await pool().save(VAULT, { notes: asNotes(ns) }, now.readAt);
  };
  return legDoorsServing({
    me: { signerId: 'ada', wrappingSecret: wrapping.secret, companyKey: new Uint8Array(32).fill(0x11) },
    signers,
    records,
    inFlight: {
      ...inFlightInMemory<PaymentInFlight>(),
      get: async () => (keptStep === null ? null : { ...keptStep, claim: 'earlier' })
    }
  });
};
const leg: Leg = {
  records: recordsServing(),
  accountId: 'acc_1',
  runId: 'run_1',
  viewingKey: '00'.repeat(32),
  deps: {
    detailsOf: vaultDetails,
    runPayload: pureCircuits.runPayload,
    proposalIdOf: pureCircuits.proposalIdOf,
    paidAmong: async () => null
  }
};

beforeEach(() => {
  calls.length = 0;
  paidOnTheAccount = new Set();
  moveOnce = null;
  planned = [];
  planAnswer = null;
  movedTo = null;
  movesEveryTime = 0;
  unnamed = new Set();
  accountLags = false;
  charging = 'no-policy';
  charges.length = 0;
  raisedByALeaver = false;
  askedInCalls = false;
  rebuiltTo = null;
  rebuilds = 0;
  stopsAt = null;
  keptStep = null;
  keptStepWasOver = false;
  stillOnItsWay = false;
  foundPaid = new Set();
});

describe('A STEP STILL ON ITS WAY WHEN THE LEG IS PAID AGAIN', () => {
  const THREE = [
    { nonce: 'a1'.repeat(32), value: 120n },
    { nonce: 'a2'.repeat(32), value: 100n },
    { nonce: 'a3'.repeat(32), value: 90n }
  ];
  const aKeptStep = (over: Partial<PaymentInFlight>): PaymentInFlight => ({
    spent: { nonce: 'a1'.repeat(32), token: TOKEN, value: '120' },
    amount: '50',
    change: null,
    recordedAt: 0,
    ...over
  });
  const withLeaf = (p: PrivatePaymentOnTheWire, leaf: string) => ({ ...p, leaf: leaf.repeat(32) });

  it('a payment of this leg goes first, whoever a new plan would name, and nobody is paid twice', async () => {
    order = anOrder([withLeaf(aPayment(0, 20), 'c0'), withLeaf(aPayment(1, 50), 'c1')]);
    keptStep = aKeptStep({ pays: { proposal: '0F'.repeat(32), leaf: 'c1'.repeat(32) } });
    const done = await payAnApprovedLeg(await aVault(THREE), leg);
    /* RED WHEN: the leg is planned afresh while a payment of its own may still land, so the press names another person and stops. */
    expect(calls.slice(0, 2)).toEqual(['charge no-policy', 'kept payment to 1 sent again']);
    expect(calls.filter((c) => c.startsWith('pay '))).toHaveLength(1);
    expect(calls.at(-1)).toMatch(/^pay 0 20 /u);
    expect([...done.paid].sort()).toEqual([0, 1]);
  });

  it('a merge goes on with the notes it named, before the leg is planned from what it left', async () => {
    order = anOrder([aPayment(0, 20)]);
    keptStep = aKeptStep({
      merge: true,
      further: [{ nonce: 'a3'.repeat(32), token: TOKEN, value: '90' }],
      amount: '0'
    });
    await payAnApprovedLeg(await aVault(THREE), leg);
    /* RED WHEN: a merge still on its way stops the run, or a plan of other notes is made beside it. */
    expect(calls.slice(0, 2)).toEqual(['charge no-policy', 'kept merge of 2 sent again']);
  });

  it('one that is over already is let go, and the person it was for is paid by the plan', async () => {
    order = anOrder([withLeaf(aPayment(0, 20), 'c0'), withLeaf(aPayment(1, 50), 'c1')]);
    keptStep = aKeptStep({ pays: { proposal: '0F'.repeat(32), leaf: 'c1'.repeat(32) } });
    keptStepWasOver = true;
    const done = await payAnApprovedLeg(await aVault(THREE), leg);
    expect(calls.slice(0, 2)).toEqual(['charge no-policy', 'kept payment to 1 was over']);
    /* RED WHEN: a kept payment that can no longer land is counted as paid, or its person is left out of the plan. */
    expect(calls.filter((c) => c.startsWith('pay ')).map((c) => c.slice(0, 5))).toEqual(['pay 0', 'pay 1']);
    expect([...done.paid].sort()).toEqual([0, 1]);
  });

  it("another proposal's payment is not sent on by this leg", async () => {
    order = anOrder([aPayment(0, 20)]);
    keptStep = aKeptStep({ pays: { proposal: 'ee'.repeat(32), leaf: '0d'.repeat(32) } });
    await payAnApprovedLeg(await aVault(THREE), leg);
    /* RED WHEN: a press for one proposal sends another's payment. */
    expect(calls.filter((c) => c.startsWith('kept'))).toEqual([]);
  });
});

describe('A LEG PRESSED IN A SECOND WINDOW, WHILE A STEP OF THE FIRST HAS THE NOTES', () => {
  /* The first window's payment of 700 out of a note of 810 has left the vault 110. */
  const LEFT = [{ nonce: 'e8'.repeat(32), value: 110n }];
  const taken = (over: Partial<PaymentInFlight>): PaymentInFlight => ({
    spent: { nonce: 'a1'.repeat(32), token: TOKEN, value: '810' },
    amount: '700',
    change: { nonce: 'e8'.repeat(32), token: TOKEN, value: '110' },
    recordedAt: 0,
    ...over
  });
  const elsewhere = { proposal: 'ee'.repeat(32), leaf: '0d'.repeat(32) };

  it('for another payment, says what is on its way and until when, and asks for no deposit', async () => {
    order = anOrder([aPayment(0, 700)]);
    keptStep = taken({ pays: elsewhere });
    stillOnItsWay = true;
    const e: unknown = await payAnApprovedLeg(await aVault(LEFT), leg).catch((x: unknown) => x);
    /* RED WHEN: notes a payment on its way has taken are counted as missing, and a deposit nobody needs is asked for. */
    expect(e).toMatchObject({ name: 'PaymentStillInFlight', until: 1_760_000_000_000 });
    expect(String(e)).not.toMatch(/[Dd]eposit/u);
    /* RED WHEN: the run is charged, or anything sent, before the refusal. */
    expect(calls).toEqual(['asked what is on its way']);
  });

  it('for the same person, whose payment landed since the account was read, sends nothing and asks for no deposit', async () => {
    order = anOrder([aPayment(0, 700)]);
    const doors = await aVault(LEFT);
    const get = async (): Promise<null> => {
      paidOnTheAccount.add(0);
      return null;
    };
    const done = await payAnApprovedLeg({ ...doors, inFlight: { ...doors.inFlight, get } }, leg);
    /* RED WHEN: a payment that landed between two reads is told as money the vault is short of. */
    expect(done).toMatchObject({ paid: [], alreadyPaid: [0], steps: [] });
    expect(calls).toEqual([]);
  });

  it('truly short even with those notes back, still asks for the deposit', async () => {
    order = anOrder([aPayment(0, 900)]);
    keptStep = taken({ pays: elsewhere });
    stillOnItsWay = true;
    /* RED WHEN: a vault that could not pay whatever happens to the step on its way does not say what it needs. */
    await expect(payAnApprovedLeg(await aVault(LEFT), leg)).rejects.toThrow(/holds 810 .* Deposit 90 more/u);
    expect(calls).toEqual([]);
  });

  it('once the other step has ended, the leg is planned from what it left', async () => {
    order = anOrder([aPayment(0, 700)]);
    keptStep = taken({ pays: elsewhere });
    await expect(payAnApprovedLeg(await aVault(LEFT), leg)).rejects.toThrow(/Deposit 590 more/u);
    /* RED WHEN: a leg found short is read again without end. */
    expect(calls).toEqual(['asked what is on its way']);
  });
});

describe('SOMEBODY THE ACCOUNT RECORDS AS PAID BY THE TIME THEIR PAYMENT IS MADE', () => {
  const people = (n: number, kind: 'shielded' | 'unshielded' = 'shielded') =>
    Array.from({ length: n }, (_, i) => ({ ...aPayment(i, 10, kind), leaf: `c${i}`.repeat(32) }));

  it('is not paid again: the rest is planned again without them, however many there are, and they are counted as paid already', async () => {
    order = anOrder(people(6));
    foundPaid = new Set([0, 1, 2, 3, 4]);
    const done = await payAnApprovedLeg(await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]), leg);
    /* RED WHEN: a payment a proving service sent itself uses up one of the leg's plans, so the leg stops with people owed. */
    expect(calls.filter((c) => c.startsWith('found'))).toHaveLength(5);
    expect(calls.filter((c) => c.startsWith('pay '))).toEqual(['pay 5 10 from a1:100']);
    expect([done.paid, [...done.alreadyPaid].sort()]).toEqual([[5], [0, 1, 2, 3, 4]]);
  });

  it('is passed over in a public leg, and the next person is paid', async () => {
    order = anOrder(people(2, 'unshielded'), 'unshielded');
    foundPaid = new Set([0]);
    const done = await payAnApprovedLeg(await aVault([]), leg);
    /* RED WHEN: a person paid meanwhile stops a public leg, or is counted as paid now. */
    expect([done.paid, done.alreadyPaid]).toEqual([[1], [0]]);
  });
});

describe('PAYING AN APPROVED LEG', () => {
  it('PLANS THE LEG ONCE AND RUNS ITS STEPS IN ORDER: THE MERGE A PAYMENT NEEDS FIRST, THEN EACH PERSON, EACH SPENDING EXACTLY THE NOTES ITS STEP NAMES', async () => {
    order = anOrder([aPayment(0, 250), aPayment(1, 50)]);
    /* Three notes of 120, 100 and 90: no two cover 250, so the planner merges them first. */
    const doors = await aVault([
      { nonce: 'a1'.repeat(32), value: 120n },
      { nonce: 'a2'.repeat(32), value: 100n },
      { nonce: 'a3'.repeat(32), value: 90n }
    ]);
    const done: Paid = await payAnApprovedLeg(doors, leg);
    /* RED WHEN: a payment is sent before the merge it needs, chooses its notes instead of the step's, or the merged coin
     * and a payment's change are not carried to the step that spends them. */
    expect(calls).toEqual([
      'charge no-policy',
      'merge a1:120+a2:100+a3:90',
      'pay 0 250 from e7:310',
      'pay 1 50 from c0:60'
    ]);
    expect(done).toMatchObject({ paid: [0, 1], alreadyPaid: [] });
    expect(done.steps.map((s) => s.kind)).toEqual(['merge', 'payment', 'payment']);
    /* RED WHEN: the leg is planned more than once without its notes moving, or the planner is asked for batches. */
    expect(planned).toHaveLength(1);
    expect(bodyList(planned[0], 'units').map((u) => bodyField(u, 'kind'))).toEqual(['payment', 'payment']);
  });

  it('A LEG IS PLANNED FROM EVERY NOTE THE VAULT HOLDS: THE RECORD IS REBUILT BEFORE THE PLAN, AND THE PLAN IS MADE FROM THE RECORD AS FILED', async () => {
    order = anOrder([aPayment(0, 150)]);
    /* This device's record holds one note of 100; the vault also holds a deposit another signer's device made. */
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    rebuiltTo = [
      { nonce: 'a1'.repeat(32), value: 100n },
      { nonce: 'a2'.repeat(32), value: 90n }
    ];
    const done = await payAnApprovedLeg(doors, leg);
    /* RED WHEN: the leg is planned before the record is rebuilt, so the 90 is not seen and the leg is refused as unpayable. */
    expect(rebuilds).toBe(1);
    expect(calls).toEqual(['charge no-policy', 'pay 0 150 from a1:100+a2:90']);
    expect(done).toMatchObject({ paid: [0] });
  });

  it('A BATCH STEP IS REFUSED BY NAME AS NOT BUILT YET, AND NOTHING IS SENT FOR IT', async () => {
    order = anOrder([aPayment(0, 30)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    planAnswer = {
      ok: true,
      units: [],
      left: [],
      steps: [
        { kind: 'batch', unit: 0, notes: [{ kind: 'held', id: 'a1'.repeat(32) }], pays: 30n, change: 70n, after: [] }
      ]
    };
    charging = 'charged';
    /* RED WHEN: a batch step is sent some other way - as a payment, say - rather than refused. */
    await expect(payAnApprovedLeg(doors, leg)).rejects.toThrow(/paying a batch is not built yet/);
    /* RED WHEN: a plan that cannot be paid as planned is charged first - a fee, and the run counted in its period. */
    expect(calls).toEqual([]);
  });

  it('SKIPS EVERYONE THE ACCOUNT ALREADY RECORDS PAID, AND PAYING AGAIN SENDS NOTHING', async () => {
    order = anOrder([aPayment(0, 30), aPayment(1, 40)]);
    paidOnTheAccount = new Set([0]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    /* RED WHEN: a person the account records paid is planned or sent again. */
    expect(await payAnApprovedLeg(doors, leg)).toMatchObject({ paid: [1], alreadyPaid: [0] });
    expect(calls).toEqual(['charge no-policy', 'pay 1 40 from a1:100']);
    calls.length = 0;
    expect(await payAnApprovedLeg(doors, leg)).toEqual({ paid: [], sentNotNamed: [], alreadyPaid: [0, 1], steps: [] });
    /* RED WHEN: a leg with nobody left to pay is charged - a fee for a run nothing more is paid from. */
    expect(calls).toEqual([]);
  });

  it('WHEN THE NOTES MOVE UNDER A STEP BEFORE IT IS SENT, THE LEG IS PLANNED AGAIN FROM THE RECORD AS IT IS NOW, AND PAYS ONLY WHO IS STILL OWED', async () => {
    order = anOrder([aPayment(0, 30), aPayment(1, 40)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    /* Person 0 is paid from a1, leaving c0 of 70; another step then spends c0, and the record holds b9 of 90 instead. */
    moveOnce = `c0`.padEnd(64, '0');
    movedTo = [{ nonce: 'b9'.repeat(32), value: 90n }];
    /* The account's read lags: it does not show person 0 paid yet. */
    accountLags = true;
    const done = await payAnApprovedLeg(doors, leg);
    /* RED WHEN: a step that found its notes moved stops the leg, the replan pays person 0 again, or it plans over the
     * pool as it stood before the notes moved. */
    expect(calls).toEqual(['charge no-policy', 'pay 0 30 from a1:100', 'moved under 1', 'pay 1 40 from b9:90']);
    expect(done.paid).toEqual([0, 1]);
    expect(planned).toHaveLength(2);
  });

  it('A LEG WHOSE NOTES KEEP MOVING IS PLANNED AT MOST THREE TIMES, AND THEN SAYS SO', async () => {
    order = anOrder([aPayment(0, 30)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    movesEveryTime = 10;
    /* RED WHEN: the leg plans again without end, or gives up before trying again. */
    await expect(payAnApprovedLeg(doors, leg)).rejects.toThrow(/no longer holds a note/);
    expect(planned).toHaveLength(3);
  }, 5_000);

  it('A PAYMENT FOUND ONLY BY WHAT IT LEFT IS NOT REPORTED PAID, AND IS NOT SENT AGAIN', async () => {
    order = anOrder([aPayment(0, 30), aPayment(1, 40)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    unnamed = new Set([0]);
    const done = await payAnApprovedLeg(doors, leg);
    /* RED WHEN: a payment its own step cannot name is counted as the person paid. */
    expect(done).toMatchObject({ paid: [1], sentNotNamed: [0] });
    expect(done.steps[0]).toMatchObject({ kind: 'payment', index: 0, seenAs: 'by-what-it-left' });
  });

  it("A LEG THE VAULT CANNOT PAY IS REFUSED BY THE PLANNER'S OWN WORDS BEFORE ANY STEP IS SENT", async () => {
    order = anOrder([aPayment(0, 500)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    /* RED WHEN: a leg the notes cannot cover sends a step anyway. */
    await expect(payAnApprovedLeg(doors, leg)).rejects.toThrow(LegNotPayable);
    await expect(payAnApprovedLeg(doors, leg)).rejects.toThrow(/Deposit 400 more/);
    expect(calls).toEqual([]);
  });

  it('FROM A VAULT UNDER A POLICY, A LEG THE VAULT CANNOT PAY IS REFUSED BY THE PLANNER BEFORE THE RUN IS CHARGED: NO CHARGE IS BUILT OR SENT', async () => {
    charging = 'charged';
    order = anOrder([aPayment(0, 500)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    await expect(payAnApprovedLeg(doors, leg)).rejects.toThrow(/Deposit 400 more/);
    /* RED WHEN: the run is charged before the leg is planned - a fee, and its total counted in the period, for a leg
     * that is then refused and pays nobody. */
    expect(charges).toEqual([]);
    expect(calls).toEqual([]);
    /* The same leg, once the vault holds enough, is charged after it is planned and before its first step. */
    const funded = await aVault([{ nonce: 'a1'.repeat(32), value: 600n }]);
    const done = await payAnApprovedLeg(funded, leg);
    expect(calls).toEqual(['charge charged', 'pay 0 500 from a1:600']);
    expect(done.steps.map((x) => x.kind)).toEqual(['charge', 'payment']);
  });

  it('A LEG PAID IN PUBLIC MONEY IS NOT PLANNED: EACH PERSON STILL OWED IS PAID PUBLICLY', async () => {
    order = anOrder(
      [aPayment(0, 30, 'unshielded'), aPayment(1, 40, 'unshielded'), aPayment(2, 50, 'unshielded')],
      'unshielded'
    );
    paidOnTheAccount = new Set([1]);
    const doors = await aVault([]);
    const done = await payAnApprovedLeg(doors, leg);
    /* RED WHEN: a public leg is planned over notes, or pays a person the account records paid. */
    expect(calls).toEqual(['charge no-policy', 'pay publicly 0 30', 'pay publicly 2 50']);
    const sent: StepSent[] = [
      { kind: 'public-payment', index: 0 },
      { kind: 'public-payment', index: 2 }
    ];
    expect(done.steps).toEqual(sent);
  });
  it('FROM A VAULT UNDER A POLICY THE RUN IS CHARGED TO ITS PERIOD BEFORE ANYTHING IS PAID, ONCE, AND NOT AGAIN WHEN THE LEG IS PLANNED AGAIN', async () => {
    charging = 'charged';
    order = anOrder([aPayment(0, 30), aPayment(1, 40)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]);
    moveOnce = `c0`.padEnd(64, '0');
    movedTo = [{ nonce: 'b9'.repeat(32), value: 90n }];
    accountLags = true;
    const done = await payAnApprovedLeg(doors, leg);
    /* RED WHEN: the charge is not the first thing paying does, or a leg planned again is charged again. */
    expect(calls).toEqual(['charge charged', 'pay 0 30 from a1:100', 'moved under 1', 'pay 1 40 from b9:90']);
    /* RED WHEN: the run is charged as another proposal, or with other approvals, than the leg as this device opened it. */
    expect(charges).toEqual([{ proposalId: 'prp_theLegAAAAAA', required: '2', vault: VAULT }]);
    /* RED WHEN: what the charge did is not reported with what the leg sent. */
    expect(done.steps[0]).toEqual({ kind: 'charge', spentBefore: 700n });
    expect(done.steps.map((x) => x.kind)).toEqual(['charge', 'payment', 'payment']);
  });

  it('A RUN THE CHAIN ALREADY HOLDS AS CHARGED, OR FROM A VAULT WITH NO POLICY, IS PAID WITH NO CHARGE SENT', async () => {
    for (const state of ['already-charged', 'no-policy'] as const) {
      charging = state;
      calls.length = 0;
      order = anOrder([aPayment(0, 30)]);
      paidOnTheAccount = new Set();
      const done = await payAnApprovedLeg(await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]), leg);
      /* RED WHEN: a charge is reported, or the payment is not made, for a run that needs none. */
      expect(
        done.steps.map((x) => x.kind),
        state
      ).toEqual(['payment']);
      expect(calls, state).toEqual([`charge ${state}`, 'pay 0 30 from a1:100']);
    }
  });

  it('WHO RAISED THE RUN IS ASKED BEFORE EACH PAYMENT, AND A RUN RAISED BY A SEAT WHOSE REMOVAL IS RAISED IS NOT PAID', async () => {
    order = anOrder([aPayment(0, 30), aPayment(1, 40)]);
    askedInCalls = true;
    await payAnApprovedLeg(
      await aVault([
        { nonce: 'a1'.repeat(32), value: 50n },
        { nonce: 'a2'.repeat(32), value: 50n }
      ]),
      leg
    );
    /* RED WHEN: a payment is sent without this device first asking whether the run was raised by a seat whose removal is raised. */
    expect(calls.filter((c) => c.startsWith('who raised') || c.startsWith('pay'))).toEqual([
      'who raised prp_theLegAAAAAA',
      'pay 0 30 from a1:50',
      'who raised prp_theLegAAAAAA',
      'pay 1 40 from a2:50'
    ]);
    calls.length = 0;
    paidOnTheAccount = new Set();
    raisedByALeaver = true;
    /* RED WHEN: a staying device pays a run in private money that a seat whose removal is raised raised. */
    await expect(
      payAnApprovedLeg(
        await aVault([
          { nonce: 'a1'.repeat(32), value: 50n },
          { nonce: 'a2'.repeat(32), value: 50n }
        ]),
        leg
      )
    ).rejects.toThrow(/raised by a signer whose removal is raised/u);
    expect(calls.filter((c) => c.startsWith('pay'))).toEqual([]);
    calls.length = 0;
    order = anOrder([aPayment(0, 30, 'unshielded')], 'unshielded');
    /* RED WHEN: a staying device pays a run in public money that a seat whose removal is raised raised. */
    await expect(payAnApprovedLeg(await aVault([]), leg)).rejects.toThrow(
      /raised by a signer whose removal is raised/u
    );
    expect(calls.filter((c) => c.startsWith('pay'))).toEqual([]);
  });

  it('A CHARGE REFUSED STOPS THE LEG BEFORE ANY PAYMENT IS SENT', async () => {
    charging = 'refused';
    order = anOrder([aPayment(0, 30, 'unshielded')], 'unshielded');
    /* RED WHEN: a payment goes out from a policy vault after its charge was refused - the chain refuses it after a fee. */
    await expect(payAnApprovedLeg(await aVault([]), leg)).rejects.toThrow(/past its limit for the period/u);
    expect(calls).toEqual(['charge refused']);
  });
});

describe('A LEG THAT STOPS PART WAY, AND PAID AGAIN', () => {
  it('A PRIVATE LEG STOPPED AFTER ITS FIRST PERSON SAYS WHO WAS PAID AND WHY IT STOPPED; PAID AGAIN, ONLY THE PERSON STILL OWED IS PAID', async () => {
    order = anOrder([aPayment(0, 30), aPayment(1, 40), aPayment(2, 20)]);
    const doors = await aVault([{ nonce: 'a1'.repeat(32), value: 200n }]);
    stopsAt = 1;
    const stopped = await payAnApprovedLeg(doors, leg).catch((e: unknown) => e);
    /* RED WHEN: a stop after a payment went is thrown as the step's own error, losing who the leg had already paid. */
    expect(stopped).toBeInstanceOf(LegStopped);
    if (!(stopped instanceof LegStopped)) throw new Error('the leg did not stop');
    const { done, cause } = stopped;
    expect(done).toMatchObject({ paid: [0], sentNotNamed: [], alreadyPaid: [], payees: 3 });
    expect(done.steps.map((x) => x.kind)).toEqual(['payment']);
    expect(messageOf(cause)).toMatch(/the wallet stopped waiting/u);
    expect(stopped.message).toMatch(/1 of the leg's 3 payment\(s\) were sent/u);
    /* Paid again: the account shows person 0 paid and person 1's payment landed; only person 2 is owed. */
    stopsAt = null;
    calls.length = 0;
    paidOnTheAccount.add(1);
    const again = await payAnApprovedLeg(doors, leg);
    /* RED WHEN: paying again sends a payment to anyone the account records paid. */
    expect(calls.filter((c) => c.startsWith('pay'))).toEqual([expect.stringMatching(/^pay 2 20 /u)]);
    expect(again).toMatchObject({ paid: [2], alreadyPaid: [0, 1] });
  });

  it('A PRESS THAT SENDS NOTHING ON A LEG PARTLY PAID EARLIER SAYS WHO WAS PAID, WHY EVER IT STOPS', async () => {
    const five = (form: 'shielded' | 'unshielded') => [0, 1, 2, 3, 4].map((i) => aPayment(i, 30, form));
    const paidEarlier = { paid: [], sentNotNamed: [], alreadyPaid: [0, 1], steps: [], payees: 5 };
    paidOnTheAccount.add(0).add(1);
    order = anOrder(five('shielded'));
    /* RED WHEN: another payment took the vault's coins, and a run that paid two people is told as one that paid nobody. */
    const short = await payAnApprovedLeg(await aVault([{ nonce: 'a1'.repeat(32), value: 10n }]), leg).catch((e) => e);
    expect(short).toBeInstanceOf(LegStopped);
    expect(short).toMatchObject({ done: paidEarlier, cause: expect.any(LegNotPayable) });
    /* RED WHEN: a key is missing at the second press, and those paid at the first are not told of. */
    for (const form of ['shielded', 'unshielded'] as const) {
      order = anOrder(five(form), form);
      stopsAt = 2;
      const vault = await aVault(form === 'shielded' ? [{ nonce: 'a1'.repeat(32), value: 200n }] : []);
      const stopped = await payAnApprovedLeg(vault, leg).catch((e) => e);
      expect(stopped, form).toBeInstanceOf(LegStopped);
      expect(stopped, form).toMatchObject({ done: paidEarlier });
      expect(String(stopped), form).toMatch(/0 of the leg's 5 payment\(s\) were sent and 2 were already paid/u);
    }
  });

  it('A PUBLIC LEG STOPPED AFTER ITS FIRST PERSON SAYS WHO WAS PAID; PAID AGAIN, NOBODY THE ACCOUNT RECORDS PAID IS PAID AGAIN', async () => {
    order = anOrder([aPayment(0, 30, 'unshielded'), aPayment(1, 40, 'unshielded')], 'unshielded');
    stopsAt = 1;
    const stopped = await payAnApprovedLeg(await aVault([]), leg).catch((e: unknown) => e);
    /* RED WHEN: a public leg's stop loses the payments it had already sent. */
    expect(stopped).toBeInstanceOf(LegStopped);
    if (!(stopped instanceof LegStopped)) throw new Error('the leg did not stop');
    expect(stopped.done).toMatchObject({ paid: [0], payees: 2 });
    stopsAt = null;
    calls.length = 0;
    await payAnApprovedLeg(await aVault([]), leg);
    expect(calls.filter((c) => c.startsWith('pay'))).toEqual(['pay publicly 1 40']);
  });

  it("A STOP BEFORE ANY STEP WAS SENT IS THE STEP'S OWN REFUSAL, NOT A LEG STOPPED PART WAY", async () => {
    order = anOrder([aPayment(0, 30)]);
    stopsAt = 0;
    /* RED WHEN: a leg that sent nothing is reported as one stopped part way. */
    const stopped = await payAnApprovedLeg(await aVault([{ nonce: 'a1'.repeat(32), value: 100n }]), leg).catch(
      (e: unknown) => e
    );
    expect(stopped).not.toBeInstanceOf(LegStopped);
  });
});

describe('A PLAN WITH A MERGE', () => {
  it('charges the run, merges the notes, then pays from the merged one', async () => {
    charging = 'charged';
    order = anOrder([aPayment(0, 250)]);
    const vault = await aVault([
      { nonce: 'a1'.repeat(32), value: 120n },
      { nonce: 'a2'.repeat(32), value: 100n },
      { nonce: 'a3'.repeat(32), value: 90n }
    ]);
    /* RED WHEN: a merge is sent before the run is charged, or the payment before its merge. */
    await payAnApprovedLeg(vault, leg);
    expect(calls).toEqual(['charge charged', 'merge a1:120+a2:100+a3:90', 'pay 0 250 from e7:310']);
  });
});
