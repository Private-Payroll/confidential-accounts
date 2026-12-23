/** A payroll run, paid one payee at a time: signers approve one proposal for the whole run, and the vault pays each
 * person by proving they belong to it. Read "reading one payment off the chain" first. */
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import { type buildPayoutTree, type PayoutLeafInput, payoutLeafOf } from 'vaults-core/midnight/payout-tree.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import {
  AccountSimulator,
  type Change,
  change,
  invitePayloadFor,
  payoutTreeOf,
  privateStateFor,
  rootOfTestLeaves,
  sumArgsOf
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const OUTSIDER = privateStateFor(9);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

/** A vault is any 32 bytes as far as the account is concerned; it never dereferences one. */
const PAYROLL = new Uint8Array(32).fill(0xa1);
const TREASURY = new Uint8Array(32).fill(0xb2);

const govChange = (seed: number): Change => change(0n, seed);
const carrying = (sim: AccountSimulator, d: ReturnType<typeof privateStateFor>, c: Change) => sim.applying(d, c);

/** A run of `n` payees. The details are opaque bytes: the account cannot tell a payee from a hash, and nor can this test. */
const runOf = (n: number, seed = 0): PayoutLeafInput[] =>
  Array.from({ length: n }, (_, i) => ({
    details: toHex(bytes(seed + i + 1)),
    nonce: toHex(bytes(seed + i + 101))
  }));

/* A fixed clock, in seconds since the Unix epoch as the runtime's `secondsSinceEpoch`: a run's payments must fall
 * inside its approved window. */
const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);

const liveAccount = async (threshold = 2n) => {
  const sim = await AccountSimulator.liveAccount([A, B], threshold);
  sim.at(NOW);
  return sim;
};

/** Raises and approves a run for `vault`, and hands back everything a payer needs. */
const approvedRun = async (
  sim: AccountSimulator,
  vault: Uint8Array,
  payments: PayoutLeafInput[],
  c: Change,
  window: { from: bigint; until: bigint } = { from: OPENS, until: CLOSES }
) => {
  await sim.adoptVault(vault, [A, B]);
  const tree = payoutTreeOf(payments);
  const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, window.from, window.until, 0n);
  await sim.as(carrying(sim, A, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from: window.from,
    until: window.until,
    vault
  });
  const id = sim.proposalId(payload, c.salt, vault);
  await sim.as(carrying(sim, B, c)).approve(id);
  return { tree, id, payload, window };
};

/** The arguments for paying payee `i` of a run. */
const claimFor = (
  run: {
    tree: ReturnType<typeof buildPayoutTree>;
    id: Uint8Array;
    window?: { from: bigint; until: bigint };
  },
  payments: PayoutLeafInput[],
  vault: Uint8Array,
  c: Change,
  i: number
) => ({
  proposal: run.id,
  vault,
  root: fromHex(run.tree.root),
  payees: run.tree.payees,
  from: run.window?.from ?? OPENS,
  until: run.window?.until ?? CLOSES,
  salt: c.salt,
  details: fromHex(payments[i].details),
  nonce: fromHex(payments[i].nonce),
  ...sumArgsOf(run.tree, i)
});

describe('a run is paid one payee at a time', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await liveAccount();
  });

  it('THE HEADLINE: a five-payee run takes five payments, and the fifth closes it', async () => {
    const c = govChange(11);
    const payments = runOf(5);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    for (let i = 0; i < 5; i++) {
      expect(sim.isOpen(run.id)).toBe(true);
      await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, i));
    }

    /* RED WHEN a run stays open after its last payment, or a payment before the last closes it. */
    expect(sim.isOpen(run.id)).toBe(false);
    expect(sim.runWindow(run.id)).toBeUndefined();
    expect(sim.ledger.uses.member(run.id)).toBe(false);
    /* RED WHEN the close leaves the run in the set of runs that began paying. */
    expect(sim.ledger.paying.member(run.id)).toBe(false);
    for (const leaf of run.tree.leaves) {
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(leaf)))).toBe(true);
    }
    /* RED WHEN a closed run can be closed again. */
    await expect(
      sim
        .at(Number(CLOSES))
        .as(carrying(sim, A, c))
        .closeDeadProposal(run.id)
    ).rejects.toThrow(/there is no open proposal with that id/);
    sim.at(NOW);
  });

  it('a payment before the window opens is refused, and works once it does', async () => {
    /* Six months approved in one sitting, and month four cannot be paid in month one. */
    const c = govChange(31);
    const payments = runOf(1);
    const future = { from: BigInt(NOW + 86_400), until: BigInt(NOW + 172_800) };
    const run = await approvedRun(sim, PAYROLL, payments, c, future);

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0))
    ).rejects.toThrow(/has not started/i);

    await sim
      .at(NOW + 86_400)
      .as(carrying(sim, A, c))
      .recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0));
    sim.at(NOW);
  });

  it('a payment after the window closes is refused, and the unpaid are stranded', async () => {
    /* Three of four paid, the window shuts, and the last payee needs a new proposal. */
    const c = govChange(32);
    const payments = runOf(4);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    for (let i = 0; i < 3; i++) {
      await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, i));
    }

    sim.at(Number(CLOSES));
    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 3))
    ).rejects.toThrow(/window for this run has closed/i);

    // The three that landed stay landed. Nothing is unwound by expiry.
    for (let i = 0; i < 3; i++) {
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(run.tree.leaves[i])))).toBe(true);
    }
    /* RED WHEN an unfinished run can be swept before its window closes, or not by anyone once it has. */
    await expect(sim.at(Number(CLOSES) - 1).closeDeadProposal(run.id)).rejects.toThrow(
      /this run can still be paid: its payment window is open and enough signers remain to approve it/
    );
    await sim.at(Number(CLOSES)).as(OUTSIDER).closeDeadProposal(run.id);
    expect(sim.isOpen(run.id)).toBe(false);
    expect(sim.runWindow(run.id)).toBeUndefined();
    sim.at(NOW);
  });

  it('A RETRY RUN CAN PAY A STRAGGLER WHILE THE ORIGINAL IS STILL OPEN, AND CANNOT DOUBLE-PAY', async () => {
    /* A payment is recorded by its leaf alone, so the same person in two runs cannot be paid under each. */
    const c = govChange(33);
    const payments = runOf(4);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0));
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 1));

    // The operator retries the two that were missed, REUSING their leaves.
    const c2 = govChange(34);
    const outstanding = [payments[2], payments[3]];
    const retry = await approvedRun(sim, PAYROLL, outstanding, c2);

    await sim.as(carrying(sim, A, c2)).recordPaymentFromVault(claimFor(retry, outstanding, PAYROLL, c2, 0));

    // Now the ORIGINAL run tries the same person. Both proposals are open.
    expect(sim.isOpen(run.id)).toBe(true);
    expect(sim.isOpen(retry.id)).toBe(true);
    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 2))
    ).rejects.toThrow(/already been made/i);

    // And the one nobody has paid yet still goes through, from either run.
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 3));
    await expect(
      sim.as(carrying(sim, A, c2)).recordPaymentFromVault(claimFor(retry, outstanding, PAYROLL, c2, 1))
    ).rejects.toThrow(/already been made/i);
  });

  it('a one-payee run is the same mechanism, not a special case', async () => {
    const c = govChange(12);
    const payments = runOf(1);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0));
    // Closed by its one payment, exactly like the last payment of a run of five hundred.
    expect(sim.isOpen(run.id)).toBe(false);
  });

  it('the same payee cannot be paid twice from one run', async () => {
    const c = govChange(13);
    const payments = runOf(3);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 1));
    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 1))
    ).rejects.toThrow(/already been made/i);

    // And the run is still payable for everybody else.
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0));
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 2));
  });

  it('RETRYING A HALF-FINISHED RUN IS SAFE, which a status report depends on', async () => {
    /* Resumed on another device after two of four payments, all four are retried: the two paid are refused, the rest go. */
    const c = govChange(14);
    const payments = runOf(4);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0));
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 1));

    const outcomes: string[] = [];
    for (let i = 0; i < 4; i++) {
      try {
        await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, i));
        outcomes.push('paid');
      } catch {
        outcomes.push('refused');
      }
    }
    expect(outcomes).toEqual(['refused', 'refused', 'paid', 'paid']);
    expect(sim.isOpen(run.id)).toBe(false);
  });

  it('a payee who is not in the run cannot be paid from it', async () => {
    const c = govChange(15);
    const payments = runOf(3);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    // Somebody who was never in this payroll, with a well-formed path of their own.
    const stranger = runOf(1, 900);
    const strangerTree = payoutTreeOf(stranger);

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault({
        ...claimFor(run, payments, PAYROLL, c, 0),
        details: fromHex(stranger[0].details),
        nonce: fromHex(stranger[0].nonce),
        ...sumArgsOf(strangerTree, 0)
      })
    ).rejects.toThrow(/not for this payee|not in the approved run/i);
  });

  it('a started run cannot be cancelled, so nobody strands the unpaid', async () => {
    /* A run can be cancelled until its window opens, not once payments may start, so no run is left half paid by a
     * cancel; a run approved for next month stays changeable. */
    const c = govChange(35);
    const payments = runOf(3);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0));
    await expect(sim.as(carrying(sim, A, c)).cancel(run.id)).rejects.toThrow(/already started/i);
    expect(sim.isOpen(run.id)).toBe(true);

    // The other two are still payable, which is the whole point.
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 1));
  });

  it('a run whose window has NOT opened can still be cancelled, which is what makes a schedule changeable', async () => {
    /* Six months approved in one sitting, two people leave: month four must be stoppable until it could start paying. */
    const c = govChange(36);
    const payments = runOf(3);
    const future = { from: BigInt(NOW + 86_400), until: BigInt(NOW + 172_800) };
    const run = await approvedRun(sim, PAYROLL, payments, c, future);

    await sim.as(carrying(sim, A, c)).cancel(run.id);
    expect(sim.isOpen(run.id)).toBe(false);
    expect(sim.runWindow(run.id)).toBeUndefined();
  });

  it('A GOVERNANCE PROPOSAL IS SWEPT BY NOBODY BEFORE ITS DEADLINE, AND BY ANYONE AFTER', async () => {
    const c = govChange(41);
    const payload = pureCircuits.setThresholdPayload(2n);
    const deadline = BigInt(NOW + 86_400);
    await sim.as(carrying(sim, A, c)).propose(payload, undefined, deadline);
    const id = sim.proposalId(payload, c.salt);
    expect(sim.isOpen(id)).toBe(true);
    expect(sim.runWindow(id)).toBeUndefined();

    /* RED WHEN a governance proposal can be swept while it can still be carried out. */
    for (const at of [NOW, Number(deadline) - 1]) {
      await expect(sim.at(at).as(OUTSIDER).closeDeadProposal(id)).rejects.toThrow(
        /that change can still be carried out; until its time passes only the signer who raised it can withdraw it/
      );
    }
    expect(sim.isOpen(id)).toBe(true);
    /* RED WHEN an expired governance proposal stays open for want of its raiser. */
    await sim.at(Number(deadline)).as(OUTSIDER).closeDeadProposal(id);
    expect(sim.isOpen(id)).toBe(false);
    expect(sim.ledger.approvals.member(id)).toBe(false);
    sim.at(NOW);
  });

  it('refuses a run whose window ends before it opens', async () => {
    const c = govChange(37);
    const tree = payoutTreeOf(runOf(2));
    await expect(
      sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: CLOSES,
        until: OPENS,
        vault: PAYROLL
      })
    ).rejects.toThrow(/the time to carry out this proposal ends before it starts/i);
  });

  it('refuses a run with nobody in it, on chain as well as in the client', async () => {
    const c = govChange(38);
    const tree = payoutTreeOf(runOf(1));
    await expect(
      sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: 0n,
        from: OPENS,
        until: CLOSES,
        vault: PAYROLL
      })
    ).rejects.toThrow(/this proposal names nobody to pay and nothing to set up/i);
  });

  it('refuses a claim before the run has enough approvals', async () => {
    const c = govChange(16);
    await sim.adoptVault(PAYROLL, [A, B]);
    const payments = runOf(2);
    const tree = payoutTreeOf(payments);
    const payload = pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n);
    await sim.as(carrying(sim, A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      vault: PAYROLL
    });
    const id = sim.proposalId(payload, c.salt, PAYROLL);
    /* A's raise counted A: one approval of two. */

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault({
        proposal: id,
        vault: PAYROLL,
        root: fromHex(tree.root),
        payees: tree.payees,
        from: OPENS,
        until: CLOSES,
        salt: c.salt,
        details: fromHex(payments[0].details),
        nonce: fromHex(payments[0].nonce),
        ...sumArgsOf(tree, 0)
      })
    ).rejects.toThrow(/not enough approvals/i);
  });

  it('a run approved for payroll is MEANINGLESS at the treasury', async () => {
    const c = govChange(17);
    const payments = runOf(2);
    const run = await approvedRun(sim, PAYROLL, payments, c);
    /* Both are the company's vaults, so what refuses is the run, not the adoption. */
    await sim.adoptVault(TREASURY, [A, B], 393);

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, TREASURY, c, 0))
    ).rejects.toThrow(/not this proposal|were not given it/i);
  });
});

describe('what a watcher learns from one payment', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await liveAccount();
  });

  it('THE ATTACK: reading one payment off the chain does not let you claim the next payee', async () => {
    /* The first payment discloses its path, whose level-0 sibling is payee 1's leaf: a watcher holds that leaf, so
     * quoting a leaf must not be enough to claim it. */
    const c = govChange(21);
    const payments = runOf(2);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 0));

    // What the watcher can see: payee 1's leaf, from the path they just read.
    const leafTheyCanSee = payoutLeafOf(payments[1]);
    expect(run.tree.leaves[1]).toBe(leafTheyCanSee);

    /* Without the (details, nonce) behind the leaf, every claim a watcher can build names a leaf not in the run. */
    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault({
        ...claimFor(run, payments, PAYROLL, c, 1),
        details: bytes(200),
        nonce: bytes(201)
      })
    ).rejects.toThrow(/that payee is not in the approved run/i);

    // The real payee is still payable, which is the point: no denial of service.
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, payments, PAYROLL, c, 1));
    expect(sim.isOpen(run.id)).toBe(false);
  });

  it('the right details with the wrong nonce is not a claim', async () => {
    const c = govChange(22);
    const payments = runOf(2);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault({
        ...claimFor(run, payments, PAYROLL, c, 0),
        nonce: bytes(250)
      })
    ).rejects.toThrow(/that payee is not in the approved run/i);
  });

  it('the run root cannot be swapped for one the claimant prefers', async () => {
    const c = govChange(23);
    const payments = runOf(2);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    const mine = runOf(1, 700);
    const myTree = payoutTreeOf(mine);

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault({
        ...claimFor(run, payments, PAYROLL, c, 0),
        root: fromHex(myTree.root),
        payees: myTree.payees,
        details: fromHex(mine[0].details),
        nonce: fromHex(mine[0].nonce),
        ...sumArgsOf(myTree, 0)
      })
    ).rejects.toThrow(/not this proposal|were not given it/i);
  });

  it('the payee COUNT cannot be swapped either, so a run cannot be misreported', async () => {
    /* The payee count is in the payload the id is made from, so a run cannot be reported at another size than approved. */
    const c = govChange(24);
    const payments = runOf(4);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault({
        ...claimFor(run, payments, PAYROLL, c, 0),
        payees: 1n
      })
    ).rejects.toThrow(/not this proposal|were not given it/i);
  });

  it('refuses a claim from someone who has the id but not the salt', async () => {
    const c = govChange(25);
    const payments = runOf(2);
    const run = await approvedRun(sim, PAYROLL, payments, c);

    await expect(
      sim.as(carrying(sim, A, c)).recordPaymentFromVault({
        ...claimFor(run, payments, PAYROLL, c, 0),
        salt: govChange(99).salt
      })
    ).rejects.toThrow(/not this proposal|were not given it/i);
  });
});

describe('the tree the client builds', () => {
  it('agrees with the contract about what a leaf is', () => {
    /* The client builds the tree the signers approve and the contract recomputes each leaf when claimed: one derivation. */
    const p = runOf(1, 300)[0];
    expect(payoutLeafOf(p)).toBe(hex(pureCircuits.payoutLeaf(fromHex(p.details), fromHex(p.nonce))));
  });

  it('refuses a run where two payees share a leaf, which is a reused nonce', () => {
    /* Two identical leaves are one payment to the account, so the second would be refused as a replay and one person never
     * paid: refused before anybody signs. */
    const p = runOf(1, 500)[0];
    expect(() => payoutTreeOf([p, p])).toThrow(/same leaf|nonce has been reused/i);
  });

  it('allows two payees who differ only by their nonce', () => {
    /* The legitimate case the check must not break: the same person paid twice
     * in one run, or two people owed identical amounts. */
    const a = runOf(1, 600)[0];
    const b = { details: a.details, nonce: toHex(bytes(0xee)) };
    expect(() => payoutTreeOf([a, b])).not.toThrow();
  });

  it('refuses a run with nobody in it, rather than producing an unfinishable proposal', () => {
    expect(() => payoutTreeOf([])).toThrow(/at least one payee/i);
  });

  it('gives two runs with the same people in a different order different roots', () => {
    const people = runOf(3, 400);
    const a = payoutTreeOf(people);
    const b = payoutTreeOf([people[2], people[1], people[0]]);
    expect(a.root).not.toBe(b.root);
  });
});

/** A run's id raised through the governance branch would carry no window row, so `cancel` could strand its unpaid
 * payees: the governance branch refuses any vault. RED WHEN that assert goes. */
describe('a run cannot be raised through the governance branch', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await liveAccount();
  });

  const runPayloadFor = (payments: PayoutLeafInput[]) => {
    const tree = payoutTreeOf(payments);
    return {
      tree,
      payload: pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n)
    };
  };

  it('THE SECOND ROUTE TO A RUN ID: a governance proposal that names a vault is refused', async () => {
    /* RED WHEN the governance branch's vault assert is deleted: a real run's payload, raised through governance with a
     * vault, lands with no window row. */
    const { payload } = runPayloadFor(runOf(3, 40));
    const c = govChange(140);
    await expect(sim.as(carrying(sim, A, c)).propose(payload, PAYROLL)).rejects.toThrow(
      /a change to the company cannot name a vault/
    );
    expect(sim.ledger.proposals.size()).toBe(0n);
  });

  it('and it is refused for ANY vault, not only the one a run would name', async () => {
    /* The id is `proposalIdOf(payload, vault, salt)`, so a different vault is a
     * different id and would be a second, equally payable route. */
    const { payload } = runPayloadFor(runOf(3, 50));
    const c = govChange(141);
    await expect(sim.as(carrying(sim, A, c)).propose(payload, TREASURY)).rejects.toThrow(
      /a change to the company cannot name a vault/
    );
    expect(sim.ledger.proposals.size()).toBe(0n);
  });

  it('THE POSITIVE CONTROL: governance still works, and still gets no window row', async () => {
    /* A refusal of every governance proposal would satisfy the tests above, so this reads the ledger: governance still
     * works at `noVault()`. */
    const c = govChange(142);
    const payload = invitePayloadFor(privateStateFor(7));
    await sim.as(carrying(sim, A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    expect(sim.isOpen(id)).toBe(true);
    /* The absence `cancel` and `closeDeadProposal` both read, asserted. */
    expect(sim.runWindow(id)).toBeUndefined();
  });

  it('THE OTHER POSITIVE CONTROL: the run branch is untouched and still writes its window', async () => {
    const payments = runOf(3, 60);
    const c = govChange(143);
    const run = await approvedRun(sim, PAYROLL, payments, c);
    expect(sim.isOpen(run.id)).toBe(true);
    expect(sim.runWindow(run.id)).toEqual({ from: OPENS, until: CLOSES });
  });
});

/** A run names the vault that will pay it: a run raised at `noVault()` would collect approvals and a fee and no vault
 * could ever pay it, since a vault hands its own address. */
describe('a run cannot be raised at the no-vault sentinel', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await liveAccount();
  });

  const NO_VAULT = pureCircuits.noVault();

  it('A RUN NAMES A VAULT: a run raised at the no-vault sentinel is refused', async () => {
    /* RED WHEN the run branch's no-vault assert is deleted: the run lands and is found on payday unpayable. */
    const tree = payoutTreeOf(runOf(3, 70));
    const c = govChange(150);
    await expect(
      sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: OPENS,
        until: CLOSES,
        vault: NO_VAULT
      })
    ).rejects.toThrow(/this proposal must name the vault it is for/);
    expect(sim.ledger.proposals.size()).toBe(0n);
    expect(
      sim.runWindow(
        sim.proposalId(pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n), c.salt, NO_VAULT)
      )
    ).toBeUndefined();
  });

  it('and the harness default is the same call: an OMITTED vault is refused too', async () => {
    /* The simulator's `proposeRun` defaults an omitted vault to `NO_VAULT`; no caller omits one, so that path is walked here. */
    const tree = payoutTreeOf(runOf(2, 80));
    const c = govChange(151);
    await expect(
      sim.as(carrying(sim, A, c)).proposeRun({
        root: fromHex(tree.root),
        payees: tree.payees,
        from: OPENS,
        until: CLOSES
      })
    ).rejects.toThrow(/this proposal must name the vault it is for/);
    expect(sim.ledger.proposals.size()).toBe(0n);
  });

  it('THE POSITIVE CONTROL: a run that names a real vault still lands, and still writes its window', async () => {
    /* An assert refusing every run would satisfy both cases above, so this reads the ledger: a run with a vault lands. */
    const c = govChange(152);
    const run = await approvedRun(sim, PAYROLL, runOf(3, 90), c);
    expect(sim.isOpen(run.id)).toBe(true);
    expect(sim.runWindow(run.id)).toEqual({ from: OPENS, until: CLOSES });
  });

  it('THE OTHER POSITIVE CONTROL: the governance branch still takes noVault(), which is the whole point of the mirror', async () => {
    /* The two asserts are opposite comparisons against one constant in one circuit: muddling them breaks governance. */
    const c = govChange(153);
    const payload = invitePayloadFor(privateStateFor(11));
    await sim.as(carrying(sim, A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    expect(sim.isOpen(id)).toBe(true);
    expect(sim.runWindow(id)).toBeUndefined();
  });
});

/** A run whose root's top byte is zero, about one in 256, raises and pays like any other. Its inputs are written out
 * by value and their property asserted, since no fixed corpus produces one reliably. */
describe('a run whose root has a zero top byte', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await liveAccount();
  });

  /** Found by enumerating three-payee runs with details n, n+1, n+2 and nonces n+1e6, n+2e6, n+3e6 (big-endian in the
   * last four bytes) at `payoutTreeOf`'s amounts and token: the first with a zero top byte was n = 6. */
  const ZERO_TOP_BYTE: PayoutLeafInput[] = [
    {
      details: '0000000000000000000000000000000000000000000000000000000000000006',
      nonce: '00000000000000000000000000000000000000000000000000000000000f4246'
    },
    {
      details: '0000000000000000000000000000000000000000000000000000000000000007',
      nonce: '00000000000000000000000000000000000000000000000000000000001e8486'
    },
    {
      details: '0000000000000000000000000000000000000000000000000000000000000008',
      nonce: '00000000000000000000000000000000000000000000000000000000002dc6c6'
    }
  ];

  /** The control, the same family at n = 7: a fix that padded short roots and mangled every other would pass the case
   * above and fail here. */
  const ORDINARY: PayoutLeafInput[] = [
    {
      details: '0000000000000000000000000000000000000000000000000000000000000007',
      nonce: '00000000000000000000000000000000000000000000000000000000000f4247'
    },
    {
      details: '0000000000000000000000000000000000000000000000000000000000000008',
      nonce: '00000000000000000000000000000000000000000000000000000000001e8487'
    },
    {
      details: '0000000000000000000000000000000000000000000000000000000000000009',
      nonce: '00000000000000000000000000000000000000000000000000000000002dc6c7'
    }
  ];

  it('THE DEFECT: the root is thirty-two bytes, and the input still has a zero top byte', () => {
    const tree = payoutTreeOf(ZERO_TOP_BYTE);
    /* The second assertion guards the first: `endsWith('00')` is the zero-top-byte property in little-endian, so an
     * edit that loses it turns this red. */
    expect(tree.root).toHaveLength(64);
    expect(tree.root.endsWith('00')).toBe(true);
  });

  it('AND AT THE OTHER SITE: rootOfLeaves pads it the same way, byte for byte', () => {
    /* `rootOfLeaves` starts from the hashes, to prove a status view describes its run: the length is checked beside
     * the equality, since two short roots agree with each other. */
    const tree = payoutTreeOf(ZERO_TOP_BYTE);
    expect(rootOfTestLeaves(tree.leaves)).toHaveLength(64);
    expect(rootOfTestLeaves(tree.leaves)).toBe(tree.root);
  });

  it('THE ORDINARY CASE IS NOT MANGLED, at both sites, and is still thirty-two bytes', () => {
    const tree = payoutTreeOf(ORDINARY);
    expect(tree.root).toHaveLength(64);
    expect(tree.root.endsWith('00')).toBe(false);
    expect(rootOfTestLeaves(tree.leaves)).toHaveLength(64);
    expect(rootOfTestLeaves(tree.leaves)).toBe(tree.root);
  });

  it('THE END THE PADDING GOES ON: the run raises AND every payee is paid from it', async () => {
    /* Paying the run, not only raising it: `recordPaymentFromVault` recomputes the root from the path, so a front-padded root
     * would raise and then refuse every payee. */
    const c = govChange(150);
    const run = await approvedRun(sim, PAYROLL, ZERO_TOP_BYTE, c);
    expect(run.tree.root).toHaveLength(64);
    expect(run.tree.root.endsWith('00')).toBe(true);
    expect(run.tree.leaves).toHaveLength(ZERO_TOP_BYTE.length);

    for (let i = 0; i < ZERO_TOP_BYTE.length; i++) {
      await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, ZERO_TOP_BYTE, PAYROLL, c, i));
    }
    for (const leaf of run.tree.leaves) {
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(leaf)))).toBe(true);
    }
  });

  it('THE CONTROL GOES TO THE CHAIN TOO, so this block does not lean on the rest of the file', async () => {
    /* The ordinary root on chain too, so a change mangling full-length roots is caught here. */
    const c = govChange(152);
    const run = await approvedRun(sim, PAYROLL, ORDINARY, c);
    expect(run.tree.root.endsWith('00')).toBe(false);
    for (let i = 0; i < ORDINARY.length; i++) {
      await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(run, ORDINARY, PAYROLL, c, i));
    }
    for (const leaf of run.tree.leaves) {
      expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(leaf)))).toBe(true);
    }
  });

  it('THE CORRECTION: a short root is refused at BOTH doors, so no quiet path ever existed', async () => {
    /* A short root never reaches the circuit: every generated binding checks the length first, so `runPayload` and
     * `recordPaymentFromVault` both refuse it. */
    const c = govChange(151);
    const run = await approvedRun(sim, PAYROLL, ZERO_TOP_BYTE, c);
    const short = fromHex(run.tree.root).slice(0, 31);
    expect(short).toHaveLength(31);

    expect(() => pureCircuits.runPayload(short, run.tree.payees, OPENS, CLOSES, 0n)).toThrow(/Bytes<32>/);
    await expect(
      sim
        .as(carrying(sim, A, c))
        .recordPaymentFromVault({ ...claimFor(run, ZERO_TOP_BYTE, PAYROLL, c, 0), root: short })
    ).rejects.toThrow(/Bytes<32>/);
  });
});

describe('a proposal opens within its limits and closes once', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await liveAccount();
    await sim.adoptVault(PAYROLL, [A, B]);
  });
  const LIFE = Number(pureCircuits.governanceLife());
  const CAP = Number(pureCircuits.runWindowCap());
  const raiseRun = (c: Change, payees: number, until: bigint) => {
    const tree = payoutTreeOf(runOf(Math.max(payees, 1)));
    return sim
      .as(carrying(sim, A, c))
      .proposeRun({ root: fromHex(tree.root), payees: BigInt(payees), from: OPENS, until, vault: PAYROLL });
  };

  it('a change to the company is raised to be decided within its life, and not carried out after its deadline', async () => {
    const payload = pureCircuits.setThresholdPayload(1n);
    /* RED WHEN a governance raise may set a deadline past its life from the chain's time. */
    await expect(
      sim.as(carrying(sim, A, govChange(51))).propose(payload, undefined, BigInt(NOW + LIFE + 1))
    ).rejects.toThrow(/a change to the company must be decided within 7 days of being raised/);
    const c = govChange(52);
    const deadline = BigInt(NOW + LIFE);
    await sim.as(carrying(sim, A, c)).propose(payload, undefined, deadline);
    const id = sim.proposalId(payload, c.salt);
    await sim.as(carrying(sim, B, c)).approve(id);
    /* RED WHEN an approved governance proposal is carried out at or after its deadline. */
    await expect(
      sim
        .at(Number(deadline))
        .as(carrying(sim, A, c))
        .setThreshold(1n, id)
    ).rejects.toThrow(/the time to carry out this change has passed/);
    await sim
      .at(Number(deadline) - 1)
      .as(carrying(sim, A, c))
      .setThreshold(1n, id);
    expect(sim.ledger.threshold).toBe(1n);
    sim.at(NOW);
  });

  it("a run's window closes within its cap of the chain's time at the raise, and a run pays somebody", async () => {
    /* RED WHEN a run may be raised with a window closing past the cap. */
    await expect(raiseRun(govChange(53), 2, BigInt(NOW + CAP + 1))).rejects.toThrow(
      /a run's payment window must close within 28 days of when it is raised/
    );
    await raiseRun(govChange(54), 2, BigInt(NOW + CAP));
    /* RED WHEN a run of nobody may be raised. */
    await expect(raiseRun(govChange(55), 0, CLOSES)).rejects.toThrow(
      /this proposal names nobody to pay and nothing to set up/
    );
  });

  it('the open runs are counted once each way: raised, then withdrawn, swept or paid out', async () => {
    const start = sim.ledger.openRuns;
    const cancelled = await approvedRun(sim, PAYROLL, runOf(2), govChange(56), {
      from: BigInt(NOW + 86_400),
      until: BigInt(NOW + 172_800)
    });
    const swept = await approvedRun(sim, PAYROLL, runOf(2, 10), govChange(57));
    const c = govChange(58);
    const paid = await approvedRun(sim, PAYROLL, runOf(1, 20), c);
    await sim.as(carrying(sim, A, govChange(59))).propose(pureCircuits.setThresholdPayload(1n));
    /* RED WHEN a governance proposal is counted as a run, or a run is not. */
    expect(sim.ledger.openRuns).toBe(start + 3n);
    await sim.as(carrying(sim, A, govChange(56))).cancel(cancelled.id);
    /* One of its two payees paid first, so the sweep closes a run that began paying. */
    await sim
      .as(carrying(sim, A, govChange(57)))
      .recordPaymentFromVault(claimFor(swept, runOf(2, 10), PAYROLL, govChange(57), 0));
    expect(sim.ledger.paying.member(swept.id)).toBe(true);
    await sim.at(Number(CLOSES)).closeDeadProposal(swept.id);
    sim.at(NOW);
    await sim.as(carrying(sim, A, c)).recordPaymentFromVault(claimFor(paid, runOf(1, 20), PAYROLL, c, 0));
    /* RED WHEN a close leaves the count behind, or lowers it twice. */
    expect(sim.ledger.openRuns).toBe(start);
    for (const run of [cancelled, swept, paid]) {
      expect([
        sim.ledger.proposals.member(run.id),
        sim.ledger.proposalState.member(run.id),
        sim.ledger.approvals.member(run.id),
        sim.ledger.approvalCounts.member(run.id),
        sim.ledger.uses.member(run.id),
        sim.ledger.paying.member(run.id)
      ]).toEqual([false, false, false, false, false, false]);
    }
    /* RED WHEN a closed run can be closed a second time. */
    await expect(sim.at(Number(CLOSES)).closeDeadProposal(swept.id)).rejects.toThrow(
      /there is no open proposal with that id/
    );
    sim.at(NOW);
    expect(sim.ledger.openRuns).toBe(start);
  });
});
