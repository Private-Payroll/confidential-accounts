/** Who has been paid, answered by the chain: some payees fail, exactly those are seen and paid again, and after an
 * interruption someone knowing only what the chain says can finish the run. */
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import type { PaymentsAmong } from 'vaults-core/core/ledger.js';
import { CLOCK_AHEAD_SECONDS } from 'vaults-core/core/proposal-filing.js';
import { type buildPayoutTree, type PayoutLeafInput } from 'vaults-core/midnight/payout-tree.js';
import { decide, emptyRegister, registerFor, skippedIndices } from 'vaults-core/midnight/run-skips.js';
import {
  describeRun,
  type PayeeAttempts,
  type RunPayments,
  runPayments,
  runStatus,
  stillToPay
} from 'vaults-core/midnight/run-status.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  AccountSimulator,
  type Change,
  change,
  payoutTreeOf,
  privateStateFor,
  rootOfTestLeaves,
  sumArgsOf
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const bytes = (n: number) => new Uint8Array(32).fill(n);
const PAYROLL = new Uint8Array(32).fill(0xa1);

const govChange = (seed: number): Change => change(0n, seed);

/* The clock and the run's window. Seconds since the Unix epoch. */
const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);

const runOf = (n: number, seed = 0): PayoutLeafInput[] =>
  Array.from({ length: n }, (_, i) => ({
    details: toHex(bytes(seed + i + 1)),
    nonce: toHex(bytes(seed + i + 101))
  }));

describe('a run reports its progress from the chain', () => {
  let sim: AccountSimulator;
  let payments: PayoutLeafInput[];
  let tree: ReturnType<typeof buildPayoutTree>;
  let id: Uint8Array;
  let c: Change;

  /* The proposal id, rebuilt with the contract's own `runPayload` and `proposalId`: `runStatus` refuses leaves that
   * are not this run's. */
  const idFrom = (leaves: string[], window: { from: bigint; until: bigint }) => {
    return toHex(
      sim.proposalId(
        pureCircuits.runPayload(
          fromHex(rootOfTestLeaves(leaves)),
          BigInt(leaves.length),
          window.from,
          window.until,
          0n
        ),
        c.salt,
        PAYROLL
      )
    );
  };

  /** A register skipping the given payees, decided by a named person with a reason. */
  const skipping = (indices: number[]) =>
    indices.reduce(
      (r, i) =>
        decide(r, {
          index: i,
          skip: true,
          by: 'kc',
          at: '2026-09-01T09:00:00Z',
          reason: 'left the company'
        }),
      emptyRegister(toHex(id), 5)
    );

  const status = (skip?: number[], now: number = NOW, attempts?: Record<number, PayeeAttempts>) =>
    runStatus(
      {
        leaves: tree.leaves,
        window: { from: OPENS, until: CLOSES },
        skips: skip ? skipping(skip) : undefined,
        attempts,
        proposal: { id: toHex(id), idFrom }
      },
      sim.ledger,
      pureCircuits.paidMovementOf,
      now
    );

  /* The same view with nothing proving the leaves are this run's, as a caller holding only a leaf list gets it; every
   * sentence it produces must say so. */
  const unverifiedStatus = (skip?: number[], now: number = NOW) =>
    runStatus(
      {
        leaves: tree.leaves,
        window: { from: OPENS, until: CLOSES },
        skips: skip ? skipping(skip) : undefined
      },
      sim.ledger,
      pureCircuits.paidMovementOf,
      now
    );

  const payOne = (i: number) =>
    sim.as(carrying(sim, A, c)).recordPaymentFromVault({
      proposal: id,
      vault: PAYROLL,
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      salt: c.salt,
      details: fromHex(payments[i].details),
      nonce: fromHex(payments[i].nonce),
      ...sumArgsOf(tree, i)
    });

  beforeEach(async () => {
    sim = await AccountSimulator.liveAccount([A, B], 2n);
    sim.at(NOW);
    await sim.adoptVault(PAYROLL, [A, B]);
    c = govChange(51);
    payments = runOf(5);
    tree = payoutTreeOf(payments);
    const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n);
    await sim.as(carrying(sim, A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      vault: PAYROLL
    });
    id = sim.proposalId(payload, c.salt, PAYROLL);
    await sim.as(carrying(sim, B, c)).approve(id);
  });

  it('says nobody is paid before anybody is', () => {
    const s = status();
    expect(s.paid).toHaveLength(0);
    expect(s.outstanding).toHaveLength(5);
    expect(s.complete).toBe(false);
    expect(s.phase).toBe('open');
    expect(describeRun(s)).toBe('0 of 5 paid, 5 outstanding');
  });

  it('names exactly who is outstanding, by index, in any order of payment', async () => {
    await payOne(3);
    await payOne(0);

    const s = status();
    expect(s.paid.map((p) => p.index)).toEqual([0, 3]);
    expect(stillToPay(s)).toEqual([1, 2, 4]);
    expect(describeRun(s)).toBe('2 of 5 paid, 3 outstanding');
  });

  it("REFUSES TO REPORT ON LEAVES THAT ARE NOT THIS RUN'S, rather than answering about another payroll", async () => {
    /* The proposal id is rebuilt from the leaves in hand and must be the run on chain: not that run is refused. */
    await payOne(0);

    const wrong = payoutTreeOf(runOf(5, 900));
    expect(() =>
      runStatus(
        {
          leaves: wrong.leaves,
          window: { from: OPENS, until: CLOSES },
          proposal: { id: toHex(id), idFrom }
        },
        sim.ledger,
        pureCircuits.paidMovementOf,
        NOW
      )
    ).toThrow(/not that run's payees/i);
  });

  it('an UNVERIFIED view says so in words, because a caller may genuinely have only leaves', () => {
    const s = runStatus(
      { leaves: tree.leaves, window: { from: OPENS, until: CLOSES } },
      sim.ledger,
      pureCircuits.paidMovementOf,
      NOW
    );
    expect(s.verified).toBe(false);
    expect(describeRun(s)).toMatch(/^UNVERIFIED against the proposal — /);
  });

  it("reports the wrong run's leaves as simply unpaid when nobody asked for a check", async () => {
    /* Unverified, the wrong leaves all read unpaid: honest but not safe alone, so the view carries `verified: false`
     * and `describeRun` leads with it. */
    await payOne(0);
    await payOne(1);

    const wrong = payoutTreeOf(runOf(5, 900));
    const s = runStatus(
      { leaves: wrong.leaves, window: { from: OPENS, until: CLOSES } },
      sim.ledger,
      pureCircuits.paidMovementOf,
      NOW
    );
    expect(s.verified).toBe(false);
    expect(s.paid).toHaveLength(0);
    expect(s.outstanding).toHaveLength(5);
  });

  it('SKIPPED AND FAILED ARE DIFFERENT THINGS, and the difference is ours to hold', async () => {
    /* Two leavers skipped on purpose and one payment not through are all unpaid leaves the chain cannot tell apart, so
     * the view must say which is which. */
    await payOne(0);
    await payOne(1);

    const s = status([2, 3]);
    expect(s.skipped.map((p) => p.index)).toEqual([2, 3]);
    expect(s.outstanding.map((p) => p.index)).toEqual([4]);
    expect(s.complete).toBe(false);
    expect(describeRun(s)).toBe('2 of 5 paid, 2 skipped, 1 outstanding');
    expect(s.skipped[0].skipDecision?.by).toBe('kc');
    expect(s.skipped[0].skipDecision?.reason).toBe('left the company');

    // Pay the last one and the run is complete WITH two people skipped.
    await payOne(4);
    const done = status([2, 3]);
    expect(done.complete).toBe(true);
    expect(describeRun(done)).toBe('all 3 paid, 2 skipped');
  });

  it('A FAILED PAYMENT IS NEVER A SKIP, which is how somebody goes unpaid for a month', async () => {
    /* Two leavers skipped on purpose and one payment refused four times: the chain cannot tell them apart, and "3
     * outstanding" would be read as the leavers plus one. */
    await payOne(0);
    await payOne(1);

    const s = status([2, 3], NOW, {
      4: { tries: 4, lastError: 'insufficient DUST on the sponsor' }
    });

    expect(s.paid.map((p) => p.index)).toEqual([0, 1]);
    expect(s.skipped.map((p) => p.index)).toEqual([2, 3]);
    expect(s.failed.map((p) => p.index)).toEqual([4]);
    expect(s.failed[0].state).toBe('failed');
    expect(s.failed[0].attempts?.lastError).toMatch(/DUST/);
    expect(describeRun(s)).toBe('2 of 5 paid, 2 skipped, 1 FAILED and needing attention, 1 outstanding');
  });

  it('nobody has tried yet is UNSENT, not failed — the two are different problems', () => {
    const s = status();
    expect(s.failed).toHaveLength(0);
    expect(s.outstanding.every((p) => p.state === 'unsent')).toBe(true);
  });

  it('a skip register raised for a DIFFERENT run is refused, not applied', async () => {
    /* Last month's skips applied to this month's run would mark the wrong people as deliberately unpaid. */
    const foreign = decide(emptyRegister('00'.repeat(32), 5), {
      index: 0,
      skip: true,
      by: 'kc',
      at: '2026-09-01T09:00:00Z',
      reason: 'left'
    });
    expect(() =>
      runStatus(
        {
          leaves: tree.leaves,
          window: { from: OPENS, until: CLOSES },
          skips: foreign,
          proposal: { id: toHex(id), idFrom }
        },
        sim.ledger,
        pureCircuits.paidMovementOf,
        NOW
      )
    ).toThrow(/those skips are for run/i);
  });

  it('a skip can be reversed, and the latest decision is the one in force', () => {
    let r = emptyRegister(toHex(id), 5);
    r = decide(r, { index: 2, skip: true, by: 'kc', at: '2026-09-01T09:00:00Z', reason: 'leaving' });
    expect(skippedIndices(r)).toEqual([2]);
    r = decide(r, { index: 2, skip: false, by: 'sam', at: '2026-09-02T09:00:00Z' });
    expect(skippedIndices(r)).toEqual([]);
    // And nothing was deleted: the argument is still readable afterwards.
    expect(r.decisions).toHaveLength(2);
  });

  /** A register with no run on it is refused where it is made as well as where it is applied.
   * RED WHEN: `emptyRegister` stops refusing a blank identity. */
  it('refuses to MINT a register with no run on it, as well as to apply one', () => {
    expect(() => emptyRegister('', 5)).toThrow(/belongs to one particular run/i);
    expect(() => emptyRegister('   ', 5)).toThrow(/belongs to one particular run/i);
    /* And the identity it refuses is exactly the one the apply side refuses. */
    expect(() => registerFor(emptyRegister(toHex(id), 5), '', 5)).toThrow(
      /nothing here says which run is being reported on/i
    );
  });

  it('refuses an unattributed skip, a blank reason, and a payee who is not in the run', () => {
    const r = emptyRegister(toHex(id), 5);
    expect(() => decide(r, { index: 1, skip: true, by: '', at: '2026-09-01T09:00:00Z', reason: 'x' })).toThrow(
      /attributable/i
    );
    expect(() => decide(r, { index: 1, skip: true, by: 'kc', at: '2026-09-01T09:00:00Z' })).toThrow(/say why/i);
    expect(() => decide(r, { index: 9, skip: true, by: 'kc', at: '2026-09-01T09:00:00Z', reason: 'x' })).toThrow(
      /there is no payee 9/i
    );
  });

  it('somebody already paid is never reported as skipped, because their money exists', async () => {
    await payOne(2);
    const s = status([2]);
    expect(s.paid.map((p) => p.index)).toEqual([2]);
    expect(s.skipped).toHaveLength(0);
  });

  it('SAYS SO LOUDLY when the window has closed with people still owed', async () => {
    /* The one state an operator must not miss: the window has closed and nothing can pay these people from this run. */
    await payOne(0);
    await payOne(1);

    const s = status(undefined, Number(CLOSES) + CLOCK_AHEAD_SECONDS);
    expect(s.phase).toBe('closed');
    expect(s.stranded.map((p) => p.index)).toEqual([2, 3, 4]);
    expect(stillToPay(s)).toEqual([]);
    expect(describeRun(s)).toMatch(/window has CLOSED with 3 still owed/);
  });

  it('A WINDOW IS OPEN ONLY WHILE THE CHAIN SURELY HOLDS IT OPEN, BY A DEVICE CLOCK THAT MAY BE OFF THE CHAIN', () => {
    const closes = Number(CLOSES);
    /* RED WHEN: a payment five minutes before the window closes, by a clock that may be ten behind, is offered to send. */
    const late = status(undefined, closes - 300);
    expect(late.phase).toBe('closing');
    expect(stillToPay(late)).toEqual([]);
    /* RED WHEN: the people still owed read stranded while the chain may still pay them from this run. */
    expect(status(undefined, closes + CLOCK_AHEAD_SECONDS - 1).stranded).toEqual([]);
    /* RED WHEN: a window the chain may not have opened yet reads open. */
    expect(status(undefined, Number(OPENS) + CLOCK_AHEAD_SECONDS - 1).phase).toBe('not started');
    expect(status(undefined, Number(OPENS) + CLOCK_AHEAD_SECONDS).phase).toBe('open');
    expect(stillToPay(status(undefined, closes - CLOCK_AHEAD_SECONDS - 1))).toEqual([0, 1, 2, 3, 4]);
    const retried = runStatus(
      {
        leaves: tree.leaves,
        window: { from: OPENS, until: CLOSES },
        retries: [{ indices: [0], window: { from: OPENS, until: CLOSES + 300n } }]
      },
      sim.ledger,
      pureCircuits.paidMovementOf,
      closes + CLOCK_AHEAD_SECONDS + 100
    );
    /* RED WHEN: a payee whose retry the chain may still hold open reads stranded. */
    expect(retried.stranded.map((p) => p.index)).toEqual([1, 2, 3, 4]);
  });

  it('a run whose window has not opened says so rather than looking stalled', () => {
    const s = status(undefined, Number(OPENS) - 1);
    expect(s.phase).toBe('not started');
    expect(describeRun(s)).toBe('not started — 5 payees, window opens later');
  });

  it('reports complete only when the last payee is paid', async () => {
    for (let i = 0; i < 4; i++) await payOne(i);
    expect(status().complete).toBe(false);
    await payOne(4);

    const s = status();
    expect(s.complete).toBe(true);
    expect(describeRun(s)).toBe('all 5 paid');
    // RED WHEN the run stays open after its last payment.
    expect(sim.isOpen(id)).toBe(false);
  });

  /* An unverified view may be of a stale run or last month's file; the completed sentences are where a reader stops
   * reading, so the disclaimer is pinned on each. */
  it('says UNVERIFIED over a run where EVERYBODY has been paid, which is where it matters most', async () => {
    for (let i = 0; i < 5; i++) await payOne(i);

    const s = unverifiedStatus();
    expect(s.verified).toBe(false);
    expect(s.complete).toBe(true);
    expect(describeRun(s)).toBe('UNVERIFIED against the proposal — all 5 paid');
  });

  /* The stranded sentence tells an operator to raise a new proposal: unverified and without the disclaimer, it would
   * send them to pay payees from a leaf list that may be another run's. */
  it('says UNVERIFIED over the sentence that tells somebody to raise another proposal', async () => {
    await payOne(0);
    await payOne(1);

    const s = unverifiedStatus(undefined, Number(CLOSES) + CLOCK_AHEAD_SECONDS);
    expect(s.phase).toBe('closed');
    expect(s.stranded.map((p) => p.index)).toEqual([2, 3, 4]);
    expect(describeRun(s)).toBe(
      'UNVERIFIED against the proposal — 2 of 5 paid — the window has CLOSED with 3 still ' +
        'owed. They need a new proposal; nothing can pay them from this run.'
    );
  });

  /* RED WHEN the disclaimer is dropped from the not-started branch. */
  it('and over a run whose window has not opened yet', () => {
    const s = unverifiedStatus(undefined, Number(OPENS) - 1);
    expect(s.phase).toBe('not started');
    expect(describeRun(s)).toBe('UNVERIFIED against the proposal — not started — 5 payees, window opens later');
  });

  it('THE ONE THAT MATTERS: a stranger with only the chain can finish an interrupted run', async () => {
    /* After two payments nobody knows which two: someone on another machine asks the chain what is left and pays it. */
    await payOne(1);
    await payOne(3);

    const toDo = stillToPay(status());
    expect(toDo).toEqual([0, 2, 4]);

    for (const i of toDo) await payOne(i);

    const s = status();
    expect(s.complete).toBe(true);
  });

  it('and retrying the WHOLE run instead is equally safe, just noisier', async () => {
    /* Re-running everything: the already-paid are refused, the rest go through, the same money moves. */
    await payOne(0);
    await payOne(1);

    const outcomes: string[] = [];
    for (let i = 0; i < 5; i++) {
      try {
        await payOne(i);
        outcomes.push('paid');
      } catch {
        outcomes.push('refused');
      }
    }
    expect(outcomes).toEqual(['refused', 'refused', 'paid', 'paid', 'paid']);
    expect(status().complete).toBe(true);
  });
});

/** A run's payments read from a ledger's answer, a union: a ledger that cannot answer and one answering that nobody
 * was paid are different facts, and no caller reaches a count without branching on which. */
describe("a run's payments, read from a ledger's answer rather than a set somebody assembled", () => {
  const tree = payoutTreeOf(runOf(5, 400));
  const window = { from: OPENS, until: CLOSES };
  const inputs = () => ({ leaves: tree.leaves, window });
  const holding = (paid: string[]): PaymentsAmong => ({ known: true, paid });

  /* Narrows the union or throws with the sentence that would have reached a person. A named predicate, since the
   * config these files are checked under does not narrow a union by a boolean discriminant. */
  type Refusal = Extract<RunPayments, { answered: false }>;
  type Answer = Extract<RunPayments, { answered: true }>;
  const isAnswered = (v: RunPayments): v is Answer => v.answered;
  const refused = (v: RunPayments): Refusal => {
    if (isAnswered(v)) throw new Error(`answered when it could not: "${v.sentence}"`);
    return v;
  };
  const told = (v: RunPayments): Answer => {
    if (!isAnswered(v)) throw new Error(`refused when it could answer: "${v.why}"`);
    return v;
  };

  /* RED WHEN the null input stops being refused: there is no leaf list to read, and the reader dereferences it. */
  it('refuses a run with no payout material at all', () => {
    const v = refused(runPayments(null, holding([]), NOW));
    expect(v.payees).toBe(0);
    expect(v.why).toMatch(/no payout leaves on record/);
  });

  /* RED WHEN the empty-leaf-list clause is dropped: the run reads complete, `all 0 paid`, over a payroll nobody was
   * paid from. */
  it('refuses a run whose leaf list is empty, rather than reporting it complete', () => {
    const v = refused(runPayments({ leaves: [], window }, holding([]), NOW));
    expect(v.payees).toBe(0);
    expect(v.why).toMatch(/no payout leaves on record/);
  });

  /* RED WHEN the no-such-account branch is dropped: a ledger that never heard of this company reads every payee unpaid. */
  it('refuses when the ledger does not hold this account at all', () => {
    const v = refused(runPayments(inputs(), null, NOW));
    expect(v.payees).toBe(5);
    expect(v.why).toMatch(/not on the ledger this service is wired to/);
  });

  /* RED WHEN the `known` branch is dropped: the refusal becomes a status in which nobody is paid, over a run the
   * ledger cannot speak about. */
  it('refuses when the ledger records no payments, and never says that nobody was paid', () => {
    const v = refused(runPayments(inputs(), { known: false, paid: [] }, NOW));
    expect(v.payees).toBe(5);
    expect(v.why).toMatch(/not a statement that nobody has been/);
  });

  /* RED WHEN the set test always answers true (`all 5 paid` over a run that paid two) or always false (the paid read
   * outstanding, and are paid twice). */
  it('reports exactly the payees the ledger named, and no others', () => {
    const v = told(runPayments(inputs(), holding([tree.leaves[0], tree.leaves[2]]), NOW));
    expect(v.status.paid.map((p) => p.index)).toEqual([0, 2]);
    expect(v.status.outstanding.map((p) => p.index)).toEqual([1, 3, 4]);
    expect(v.status.complete).toBe(false);
    expect(v.sentence).toBe('UNVERIFIED against the proposal — 2 of 5 paid, 3 outstanding');
  });

  /* RED WHEN the check that the answer names this run's payees is dropped: an answer of other values would read as
   * nobody ever paid. */
  it('refuses an answer naming somebody who is not in this run', () => {
    const stranger = payoutTreeOf(runOf(5, 900));
    expect(() => runPayments(inputs(), holding([stranger.leaves[0]]), NOW)).toThrow(/not one of this run's payees/);
  });

  /* Another run's skip register, of the same headcount, refused at the door the product calls: only the identity
   * stands between those decisions and these payees. RED WHEN the check compares the record's id with itself. */
  it("refuses another run's skip register rather than applying it to these payees", () => {
    const foreign = decide(emptyRegister('00'.repeat(32), 5), {
      index: 0,
      skip: true,
      by: 'kc',
      at: '2026-09-01T09:00:00Z',
      reason: 'left the company'
    });
    /* Everybody but payee 0 is paid, so applying these skips would report the run finished. The inner throw prints
     * the sentence that would have been shown, and never satisfies the matcher. */
    const applied = () => {
      const v = runPayments({ ...inputs(), skips: foreign }, holding(tree.leaves.slice(1)), NOW);
      throw new Error(
        isAnswered(v)
          ? `applied another run's skips to these payees: "${v.sentence}"`
          : `refused, but not over the identity: "${v.why}"`
      );
    };
    expect(applied).toThrow(/nothing here says which run is being reported on/);

    /* The same refusal for a blank identity, one space so the guard must trim. RED WHEN the guard stops trimming, or asks
     * whether the identity is undefined rather than whether there is one. */
    expect(() =>
      runPayments({ ...inputs(), skips: foreign, proposal: { id: ' ', idFrom: () => ' ' } }, holding([]), NOW)
    ).toThrow(/nothing here says which run is being reported on/);
  });

  /* RED WHEN the two sides are compared without one spelling: a leaf in upper case, which the parser accepts, would match
   * nothing and the paid would read as never attempted. */
  it('matches a payment however the leaf is spelled, rather than reporting the paid as unpaid', () => {
    const shouted = tree.leaves.map((l) => l.toUpperCase());
    const v = told(runPayments({ leaves: shouted, window }, holding([shouted[1], shouted[3]]), NOW));
    expect(v.status.paid.map((p) => p.index)).toEqual([1, 3]);
    expect(v.status.outstanding.map((p) => p.index)).toEqual([0, 2, 4]);
  });
});
