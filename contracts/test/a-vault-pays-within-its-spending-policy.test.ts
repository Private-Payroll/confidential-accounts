/**
 * A vault under a spending policy pays only runs `clearRun` charged to their period, within its bands and limit.
 * A run's root is a sum tree, so no set of payments proved against it adds up to more than the total approved.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import { fromHex, toHex } from 'vaults-core/core/crypto.js';
import {
  type PayoutLeafInput,
  type PayoutTree,
  rootOfLeaves,
  type SumStep,
  sumTreeOfLeaves
} from 'vaults-core/midnight/payout-tree.js';
import { NO_LEG, type RetryOfALeg } from 'vaults-core/midnight/spending-policy-record.js';
import { callsOnTheAccountIn, vouchingRunsIn } from 'vaults-web-shared/governed-call-builder.js';
import { beforeEach, describe, expect, it } from 'vitest';

import { pureCircuits } from '../managed/contract/index.js';
import * as accountModule from '../managed/contract/index.js';
import { pureCircuits as vaultCircuits } from '../managed-vault/contract/index.js';
import type { PolicyOpening } from '../src/witnesses.js';
import {
  A_RETIREMENT,
  AccountSimulator,
  type Change,
  change,
  OTHER_TEST_TOKEN_BYTES,
  payoutTreeOf,
  privateStateFor,
  removalPayloadFor,
  sumArgsOf,
  TEST_TOKEN_BYTES,
  transactionOfCalls
} from './simulator.js';
import { Transcript } from './transcript.js';

/** The account's history reader, as a device holds it. */
const HISTORY_READER = {
  accountPure: pureCircuits,
  accountLedger: (data: unknown) => {
    if (!(data instanceof runtime.StateValue || data instanceof runtime.ChargedState)) {
      throw new Error('the account state read is not a ledger state');
    }
    return accountModule.ledger(data);
  },
  runtimeState: runtime.ContractState
};
/** A transaction reader over the simulator's unproven calls. */
const PRE_PROOF = {
  ledger: {
    Transaction: {
      deserialize: (s: L.Signaturish['instance'], _p: string, b: L.Bindingish['instance'], tx: Uint8Array) =>
        L.Transaction.deserialize(s, 'pre-proof', b, tx)
    }
  }
};
const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);

const NOW = 1_800_000_000;
const DAY = 86_400;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);

const PAYROLL = Uint8Array.from({ length: 32 }, (_, i) => (0xa1 + i) & 0xff);
const TREASURY = Uint8Array.from({ length: 32 }, (_, i) => (0xb2 + i) & 0xff);

/** Thirty-two bytes from a seed, different for every seed this file uses. */
const bytes = (seed: number): Uint8Array => Uint8Array.from({ length: 32 }, (_, i) => (seed * 37 + i * 11 + 5) & 0xff);

/** Four bands, a limit of 1,500 a period, and thirty-day periods starting ten days ago. */
const POLICY: PolicyOpening = {
  terms: {
    bands: [
      { ceiling: 1_000n, approvals: 2n },
      { ceiling: 5_000n, approvals: 3n },
      { ceiling: 10_000n, approvals: 3n },
      { ceiling: 100_000n, approvals: 3n }
    ],
    periodLimit: 1_500n,
    periodStart: BigInt(NOW - 10 * DAY),
    periodLength: BigInt(30 * DAY)
  },
  blinding: bytes(900)
};

const assetKeyOf = (asset: Uint8Array) => pureCircuits.assetKeyOf(asset, A.assetBlinding);
const policyKeyOf = (vault: Uint8Array, asset: Uint8Array) => pureCircuits.policyKeyOf(vault, assetKeyOf(asset));
const periodKeyOf = (vault: Uint8Array, asset: Uint8Array, policy: PolicyOpening, period = 0n) =>
  pureCircuits.periodKeyOf(policyKeyOf(vault, asset), pureCircuits.policyCommitmentOf(policy), period);
/** The blinding the chain writes a total under: the company's newest pay key, the policy's key and the period. */
const totalBlindingOf = (period = 0n, vault: Uint8Array = PAYROLL, asset: Uint8Array = TEST_TOKEN_BYTES) =>
  pureCircuits.totalBlindingOf(A.payKeys!['0']!, policyKeyOf(vault, asset), period);
const periodTotalOf = (total: bigint, period = 0n) => pureCircuits.periodTotalOf(total, totalBlindingOf(period));

const live = async (devices = [A, B, C], threshold = 2n) => {
  const sim = await AccountSimulator.liveAccount(devices, threshold);
  sim.at(NOW);
  await sim.adoptVault(PAYROLL, [A, B]);
  await sim.adoptVault(TREASURY, [A, B], 392);
  return sim;
};

/** Sets `vault`'s policy for `asset` under a round raised by A (which counts as A's approval) and approved by `approvers`. */
const setPolicyOn = async (
  sim: AccountSimulator,
  vault: Uint8Array,
  policy: PolicyOpening,
  seed: number,
  asset: Uint8Array = TEST_TOKEN_BYTES,
  approvers = [A, B]
) => {
  const c = change(0n, seed, asset);
  const commitment = pureCircuits.policyCommitmentOf(policy);
  const payload = pureCircuits.setPolicyPayload(vault, assetKeyOf(asset), commitment);
  await sim.as(sim.applying(A, c)).propose(payload);
  const id = sim.proposalId(payload, c.salt);
  for (const a of approvers.filter((d) => d !== A)) await sim.as(a).approve(id);
  /* The device that carries it out holds the policy, which the chain opens for its highest band. */
  return { apply: () => sim.as({ ...sim.applying(A, c), policy }).setPolicy(vault, commitment, id), commitment, id };
};

interface Run {
  tree: PayoutTree;
  id: Uint8Array;
  c: Change;
  payments: PayoutLeafInput[];
  required: bigint;
  from: bigint;
  until: bigint;
  vault: Uint8Array;
  /** The fresh half of the run's salt. */
  fresh: Uint8Array;
}

/** The fresh half of a run's salt, from its seed. */
const freshOf = (seed: number) => bytes(seed + 300);

/** A run of its own is raised with the salt retrySaltOf(no leg, fresh), as every device raises it. */
const runChange = (seed: number, asset: Uint8Array = TEST_TOKEN_BYTES): Change => ({
  ...change(0n, seed, asset),
  salt: pureCircuits.retrySaltOf(NO_LEG(), freshOf(seed))
});

/** Raises a run of `amounts` naming `vault` as A, which counts as A's approval, and approves it by the other `approvers`. */
const raise = async (
  sim: AccountSimulator,
  vault: Uint8Array,
  amounts: bigint[],
  seed: number,
  opts: {
    required?: bigint;
    from?: bigint;
    until?: bigint;
    asset?: Uint8Array;
    approvers?: (typeof A)[];
    payments?: PayoutLeafInput[];
  } = {}
): Promise<Run> => {
  const { required = 2n, from = OPENS, until = CLOSES, asset = TEST_TOKEN_BYTES, approvers = [A, B] } = opts;
  const payments =
    opts.payments ?? amounts.map((_, i) => ({ details: toHex(bytes(seed + i)), nonce: toHex(bytes(seed + 60 + i)) }));
  const tree = payoutTreeOf(payments, amounts, asset);
  const c = runChange(seed, asset);
  await sim.as(sim.applying(A, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from,
    until,
    vault,
    required
  });
  const id = sim.proposalId(
    pureCircuits.runPayload(fromHex(tree.root), tree.payees, from, until, required),
    c.salt,
    vault
  );
  for (const a of approvers.filter((d) => d !== A)) await sim.as(sim.applying(a, c)).approve(id);
  return { tree, id, c, payments, required, from, until, vault, fresh: freshOf(seed) };
};

/** The same tree raised again as a new round, as a retry is. */
const raiseAgain = async (sim: AccountSimulator, run: Run, seed: number, approvers = [A, B]): Promise<Run> => {
  const c = runChange(seed, fromHex(run.tree.asset));
  await sim.as(sim.applying(A, c)).proposeRun({
    root: fromHex(run.tree.root),
    payees: run.tree.payees,
    from: run.from,
    until: run.until,
    vault: run.vault,
    required: run.required
  });
  const id = sim.proposalId(
    pureCircuits.runPayload(fromHex(run.tree.root), run.tree.payees, run.from, run.until, run.required),
    c.salt,
    run.vault
  );
  for (const a of approvers.filter((d) => d !== A)) await sim.as(sim.applying(a, c)).approve(id);
  return { ...run, id, c, fresh: freshOf(seed) };
};

/**
 * Charges `run` to `period`, from `device`, holding `policy` and what the period has been charged;
 * for a retry charged against its leg, naming the leg and holding what its retries have taken.
 */
const clear = (
  sim: AccountSimulator,
  run: Run,
  opts: {
    period?: bigint;
    spent?: bigint;
    device?: typeof A;
    policy?: PolicyOpening;
    total?: bigint;
    asset?: Uint8Array;
    retry?: RetryOfALeg;
    taken?: bigint;
    /** The blinding the device opens the stored total with; the one the chain wrote it under unless named. */
    blinding?: Uint8Array;
  } = {}
) => {
  const { period = 0n, spent = 0n, device = A, policy = POLICY } = opts;
  const state = {
    ...sim.applying(device, run.c),
    policy,
    periodSpent: spent,
    legTaken: opts.taken ?? 0n,
    totalBlinding: opts.blinding ?? totalBlindingOf(period, run.vault, opts.asset ?? TEST_TOKEN_BYTES)
  };
  if (opts.asset) state.assetId = opts.asset;
  return sim.as(state).clearRun({
    proposal: run.id,
    vault: run.vault,
    root: fromHex(run.tree.root),
    payees: run.tree.payees,
    from: run.from,
    until: run.until,
    required: run.required,
    salt: run.c.salt,
    top: run.tree.top,
    total: opts.total ?? run.tree.total,
    period,
    fresh: run.fresh,
    retry: opts.retry
  });
};

/**
 * Raises and approves a retry of `leg` paying `payments` again at the leg's leaves, at `amounts`, its salt bound to
 * the root of `boundTo` (the leg unless named), inside the leg's window unless another is named.
 */
const raiseRetry = async (
  sim: AccountSimulator,
  leg: Run,
  payments: PayoutLeafInput[],
  amounts: bigint[],
  seed: number,
  boundTo: Run = leg,
  window: { from: bigint; until: bigint } = leg
): Promise<Run> => {
  const tree = payoutTreeOf(payments, amounts);
  const c = { ...change(0n, seed), salt: pureCircuits.retrySaltOf(fromHex(boundTo.tree.root), freshOf(seed)) };
  const { from, until } = window;
  await sim.as(sim.applying(A, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from,
    until,
    vault: leg.vault,
    required: leg.required
  });
  const id = sim.proposalId(
    pureCircuits.runPayload(fromHex(tree.root), tree.payees, from, until, leg.required),
    c.salt,
    leg.vault
  );
  for (const a of [B]) await sim.as(sim.applying(a, c)).approve(id);
  return { tree, id, c, payments, required: leg.required, from, until, vault: leg.vault, fresh: freshOf(seed) };
};

/** What a charge names about the leg a retry pays again. */
const retryOf = (leg: Run): RetryOfALeg => ({
  leg: fromHex(leg.tree.root),
  legTop: leg.tree.top,
  legTotal: leg.tree.total
});

/** What a leg's retries have taken, as the chain commits it under its period's total blinding. */
const legTakenOf = (total: bigint, period = 0n) => pureCircuits.legTakenOf(total, totalBlindingOf(period));

/** Where the chain keeps what a leg's retries have taken: under the record that the leg was charged. */
const legChargedKeyOf = (leg: Run, policy = POLICY, period = 0n) =>
  pureCircuits.chargedKeyOf(periodKeyOf(leg.vault, TEST_TOKEN_BYTES, policy, period), fromHex(leg.tree.root));

/** Records payee `i` of `run` as paid by `payingVault` (the run's own vault unless named). */
const pay = (sim: AccountSimulator, run: Run, i: number, over: Record<string, unknown> = {}) =>
  sim.as(sim.applying(A, run.c)).recordPaymentFromVault({
    proposal: run.id,
    vault: run.vault,
    root: fromHex(run.tree.root),
    payees: run.tree.payees,
    from: run.from,
    until: run.until,
    required: run.required,
    salt: run.c.salt,
    details: fromHex(run.payments[i]!.details),
    nonce: fromHex(run.payments[i]!.nonce),
    ...sumArgsOf(run.tree, i),
    ...over
  });

const paidLeaf = (sim: AccountSimulator, run: Run, i: number) =>
  sim.ledger.movements.member(pureCircuits.paidMovementOf(fromHex(run.tree.leaves[i]!)));

describe('the sum tree: a root binds what its run can pay in total', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
  });

  it('pays each payee at the amount and in the token its leaf carries, and nothing else', async () => {
    const run = await raise(sim, PAYROLL, [300n, 200n], 10);
    /* RED WHEN the path's sum drops the amount: another amount then reaches the root. The leaf node need not hash it, since every parent hashes both children's sums. */
    await expect(pay(sim, run, 0, { amount: 301n })).rejects.toThrow(
      /that payee is not in the approved run, at that amount and in that currency, from that vault/
    );
    /* RED WHEN the root stops hashing the token. */
    await expect(pay(sim, run, 0, { asset: OTHER_TEST_TOKEN_BYTES })).rejects.toThrow(
      /that payee is not in the approved run, at that amount and in that currency, from that vault/
    );
    await pay(sim, run, 0);
    await pay(sim, run, 1);
    expect([paidLeaf(sim, run, 0), paidLeaf(sim, run, 1)]).toEqual([true, true]);
  });

  it('A PARENT THAT CLAIMS LESS THAN ITS CHILDREN: the amounts a root can pay add up to its total, never more', async () => {
    /* Two leaves of 200 under a root naming 200, the parent claiming its right child's sum is zero: the first payee
     * is paid, and the second cannot reach the root with any sibling sum, because the parent's hash fixes both sums. */
    const payments = [0, 1].map((i) => ({ details: toHex(bytes(40 + i)), nonce: toHex(bytes(80 + i)) }));
    const leaves = payments.map((p) => pureCircuits.payoutLeaf(fromHex(p.details), fromHex(p.nonce)));
    const n0 = pureCircuits.sumLeafNode(leaves[0]!, 200n);
    const n1 = pureCircuits.sumLeafNode(leaves[1]!, 200n);
    let top = pureCircuits.sumInnerNode(n0, 200n, n1, 0n);
    const above: SumStep[] = [];
    for (let d = 1; d < 16; d++) {
      top = pureCircuits.sumInnerNode(top, 200n, 0n, 0n);
      above.push({ sibling: 0n, siblingSum: 0n, goesLeft: true });
    }
    const root = pureCircuits.sumRootOf(top, 200n, TEST_TOKEN_BYTES);
    const c = change(0n, 41);
    await sim.as(sim.applying(A, c)).proposeRun({ root, payees: 2n, from: OPENS, until: CLOSES, vault: PAYROLL });
    const id = sim.proposalId(pureCircuits.runPayload(root, 2n, OPENS, CLOSES, 0n), c.salt, PAYROLL);
    for (const a of [B]) await sim.as(sim.applying(a, c)).approve(id);
    const claim = (i: number, path: SumStep[]) =>
      sim.as(sim.applying(A, c)).recordPaymentFromVault({
        proposal: id,
        vault: PAYROLL,
        root,
        payees: 2n,
        from: OPENS,
        until: CLOSES,
        salt: c.salt,
        details: fromHex(payments[i]!.details),
        nonce: fromHex(payments[i]!.nonce),
        amount: 200n,
        asset: TEST_TOKEN_BYTES,
        path
      });

    await claim(0, [{ sibling: n1, siblingSum: 0n, goesLeft: true }, ...above]);
    /* RED WHEN an inner node stops hashing both children's sums: a sibling sum of zero then reaches the root. */
    await expect(claim(1, [{ sibling: n0, siblingSum: 0n, goesLeft: false }, ...above])).rejects.toThrow(
      /not in the approved run/
    );
    await expect(claim(1, [{ sibling: n0, siblingSum: 200n, goesLeft: false }, ...above])).rejects.toThrow(
      /not in the approved run/
    );
    expect(sim.ledger.movements.size()).toBe(2n);
  });

  it('A SUM PAST 128 BITS IS REFUSED ON THE WAY UP, not wrapped round to a small total', async () => {
    const run = await raise(sim, PAYROLL, [5n, 7n], 12);
    const max = (1n << 128n) - 1n;
    const path = run.tree.pathFor(0).map((s, d) => (d === 0 ? { ...s, siblingSum: max } : s));
    /* RED WHEN the generated step stops refusing a sum outside `Uint<128>`. */
    await expect(pay(sim, run, 0, { path })).rejects.toThrow(
      /cast from Field or Uint value to smaller Uint value failed/
    );
    expect(paidLeaf(sim, run, 0)).toBe(false);
  });

  it('THE COMPILED STEP CONSTRAINS EVERY SUM ON THE PATH TO 128 BITS', () => {
    const ir = JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'managed', 'zkir', 'recordPaymentFromVault.zkir'), 'utf8')
    );
    const ops: Record<string, unknown>[] = ir.instructions;
    const constrained = ops.filter(
      (op, i) => op.op === 'add' && ops[i + 1]?.op === 'constrain_bits' && ops[i + 1]?.bits === 128
    );
    /* RED WHEN the step's sum is no longer cast back to 128 bits in the circuit, for any of the sixteen levels. */
    expect(constrained).toHaveLength(16);
  });

  it("the device's tree and the account's walk agree on every payee's root, and the root names the asset", () => {
    const amounts = [1n, 2n, 3n, 4n, 5n];
    const payments = amounts.map((_, i) => ({ details: toHex(bytes(70 + i)), nonce: toHex(bytes(90 + i)) }));
    const tree = payoutTreeOf(payments, amounts);
    /* RED WHEN the tree builder and the contract compute a node differently. */
    for (let i = 0; i < amounts.length; i++) {
      expect(
        toHex(pureCircuits.sumPathRoot(fromHex(tree.leaves[i]!), amounts[i]!, tree.pathFor(i), TEST_TOKEN_BYTES))
      ).toBe(tree.root);
    }
    expect(tree.total).toBe(15n);
    expect(rootOfLeaves(tree.leaves, amounts, toHex(TEST_TOKEN_BYTES))).toBe(tree.root);
    /* RED WHEN the root stops committing the run's asset. */
    expect(sumTreeOfLeaves(tree.leaves, amounts, toHex(OTHER_TEST_TOKEN_BYTES)).root).not.toBe(tree.root);
  });
});

describe("setPolicy: a vault's policy for one token, under governance and the policy's own bar", () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
  });

  it('writes the commitment under a key derived from the vault and the token, and marks the vault', async () => {
    const set = await setPolicyOn(sim, PAYROLL, POLICY, 501);
    await set.apply();
    /* RED WHEN the key is derived from anything but the vault and the token's blinded key. */
    expect(sim.roleEntry(policyKeyOf(PAYROLL, TEST_TOKEN_BYTES))).toEqual(set.commitment);
    /* RED WHEN the marker is not written, or under another key. */
    expect(sim.roleEntry(pureCircuits.policyOnKeyOf(PAYROLL))).toEqual(pureCircuits.policyOnMark());
    expect(sim.roleEntry(pureCircuits.policyOnKeyOf(TREASURY))).toBeUndefined();
    expect(sim.openChange(set.id)).toBeUndefined();
  });

  it("REFUSES A CHANGE SHORT OF THE POLICY'S OWN BAR, set above the account's", async () => {
    const tc = change(0n, 502);
    const bar = pureCircuits.setPolicyBarPayload(3n);
    await sim.as(sim.applying(A, tc)).propose(bar);
    const bid = sim.proposalId(bar, tc.salt);
    for (const a of [B]) await sim.as(a).approve(bid);
    await sim.as(sim.applying(A, tc)).setPolicyBar(3n, bid);

    const set = await setPolicyOn(sim, PAYROLL, POLICY, 503);
    /* RED WHEN setPolicy stops comparing its approvals with the policy's own bar. */
    await expect(set.apply()).rejects.toThrow(/needs the approvals the company set for policy changes/);
    await sim.as(C).approve(set.id);
    await set.apply();
    expect(sim.roleEntry(policyKeyOf(PAYROLL, TEST_TOKEN_BYTES))).toEqual(set.commitment);
  });

  it('refuses one signer, a round for another policy, and the company-wide vault', async () => {
    const lone = await setPolicyOn(sim, PAYROLL, POLICY, 504, TEST_TOKEN_BYTES, [A]);
    /* RED WHEN setPolicy stops requiring the proposal to be approved. */
    await expect(lone.apply()).rejects.toThrow(/not enough approvals yet/);

    const set = await setPolicyOn(sim, PAYROLL, POLICY, 505);
    const other = pureCircuits.policyCommitmentOf({ ...POLICY, blinding: bytes(901) });
    /* RED WHEN the proposal's payload stops binding the commitment written. */
    await expect(sim.as(sim.applying(A, change(0n, 505))).setPolicy(PAYROLL, other, set.id)).rejects.toThrow(
      /that proposal is for a different policy, vault or currency/
    );
    /* RED WHEN the proposal's payload stops binding the vault. */
    await expect(sim.as(sim.applying(A, change(0n, 505))).setPolicy(TREASURY, set.commitment, set.id)).rejects.toThrow(
      /that proposal is for a different policy, vault or currency/
    );

    const company = await setPolicyOn(sim, pureCircuits.companyWide(), POLICY, 506);
    /* RED WHEN setPolicy accepts the company-wide marker as a vault. */
    await expect(company.apply()).rejects.toThrow(/set on one vault, not on the company/);

    const none = await setPolicyOn(sim, pureCircuits.noVault(), POLICY, 507);
    /* RED WHEN setPolicy accepts the governance marker as a vault. */
    await expect(none.apply()).rejects.toThrow(/a spending policy is set on a vault; name the vault it is for/);

    const bar = await setPolicyOn(sim, pureCircuits.policyBarKey(), POLICY, 508);
    /* RED WHEN setPolicy accepts the key of the approvals a policy change needs as a vault. */
    await expect(bar.apply()).rejects.toThrow(/that is not a vault; name the vault the policy is for/);
  });

  it('refuses an empty policy', async () => {
    const c = change(0n, 509);
    const empty = new Uint8Array(32);
    const payload = pureCircuits.setPolicyPayload(PAYROLL, assetKeyOf(TEST_TOKEN_BYTES), empty);
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    for (const a of [B]) await sim.as(a).approve(id);
    /* RED WHEN setPolicy stops refusing a commitment of zero bytes. */
    await expect(sim.as(sim.applying(A, c)).setPolicy(PAYROLL, empty, id)).rejects.toThrow(
      /that policy is empty; set its bands, limit and periods/
    );
  });

  it("a total that fits only the last band needs the last band's approvals", () => {
    const bands = [
      { ceiling: 1_000n, approvals: 1n },
      { ceiling: 5_000n, approvals: 2n },
      { ceiling: 10_000n, approvals: 3n },
      { ceiling: 100_000n, approvals: 4n }
    ];
    /* RED WHEN bandApprovals answers a total above the third band with anything but the fourth band's approvals. */
    expect(pureCircuits.bandApprovals(bands, 50_000n)).toBe(4n);
    expect(pureCircuits.bandApprovals(bands, 10_000n)).toBe(3n);
  });

  it('a total fits a band up to the highest ceiling, and one above it fits none', () => {
    const bands = [
      { ceiling: 1_000n, approvals: 1n },
      { ceiling: 100_000n, approvals: 4n },
      { ceiling: 5_000n, approvals: 2n },
      { ceiling: 10_000n, approvals: 3n }
    ];
    /* RED WHEN fitsABand reads only the last band, or answers a total above every band as fitting. */
    expect(pureCircuits.fitsABand(bands, 100_000n)).toBe(true);
    expect(pureCircuits.fitsABand(bands, 100_001n)).toBe(false);
  });
});

describe('clearRun: an approved run charged to its period once, inside its window', () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
    await (await setPolicyOn(sim, PAYROLL, POLICY, 510)).apply();
  });

  it("charges the run's total to its period and marks the run cleared", async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 20, { required: 2n });
    await clear(sim, run);
    /* RED WHEN the period's total is stored under another key, blinding or amount. */
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
    /* RED WHEN clearing stops marking the run charged. */
    expect(sim.runHoldOf(run.id)?.charged).toBe(true);
    /* RED WHEN the account's own state, read as a device reads its history, does not show the charged run vouching for what it was raised over. */
    const held = sim.contractStateForCall;
    if (!(held instanceof runtime.ContractState)) throw new Error('the simulator holds no contract state');
    const state = held.serialize();
    expect(
      vouchingRunsIn(HISTORY_READER, [{ state, block: { height: 1, at: 1 } }], String(sim.address)).map(
        (v) => v.chainId
      )
    ).toEqual([toHex(run.id)]);
    /* RED WHEN a run can be charged twice. */
    await expect(clear(sim, run, { spent: 1_000n })).rejects.toThrow(/already been charged to its period/);
  });

  /** The state the run was last seen open in, then the step of the payment that closed it. */
  const closedByItsPayment = async (on: AccountSimulator, run: Run) => {
    const stateNow = () => {
      const held = on.contractStateForCall;
      if (!(held instanceof runtime.ContractState)) throw new Error('the simulator holds no contract state');
      return held.serialize();
    };
    const open = { state: stateNow(), block: { height: 1, at: 1 } };
    await pay(on, run, 0);
    expect(on.isOpen(run.id)).toBe(false);
    const closing = {
      state: stateNow(),
      block: { height: 2, at: 2 },
      entryPoint: 'recordPaymentFromVault',
      succeeded: true,
      raw: transactionOfCalls([{ call: on.lastCall, entryPoint: 'recordPaymentFromVault' }])
    };
    return { open, closing };
  };
  const vouchingFor = (on: AccountSimulator, steps: Parameters<typeof vouchingRunsIn>[1]) =>
    vouchingRunsIn({ ...HISTORY_READER, ledger: PRE_PROOF.ledger }, steps, String(on.address));

  it('A RUN CLOSED BY ITS LAST PAYMENT VOUCHES, READ FROM THE CALL THAT CLOSED IT', async () => {
    const run = await raise(sim, PAYROLL, [600n], 26, { required: 2n });
    await clear(sim, run);
    const { open, closing } = await closedByItsPayment(sim, run);
    /* RED WHEN a run closed at its last payment, which no later state shows paid, is not read from the call that closed it. */
    expect(vouchingFor(sim, [open, closing])).toEqual([{ chainId: toHex(run.id), height: 2, at: 2 }]);
    /* RED WHEN the call is believed without having succeeded. */
    expect(vouchingFor(sim, [{ ...closing, succeeded: false }])).toEqual([]);
    const PARTS = [
      { id: 1, success: true },
      { id: 2, success: false }
    ];
    /* RED WHEN a run closed in a transaction that applied in part is lost, though the part of its payment applied. */
    expect(vouchingFor(sim, [open, { ...closing, succeeded: false, parts: PARTS }])).toEqual([
      { chainId: toHex(run.id), height: 2, at: 2 }
    ]);
  });

  it("A RUN ON A VAULT WHOSE BAR IS BELOW THE ACCOUNT'S THRESHOLD, CLOSED BY ITS ONE PAYMENT AT THAT BAR, VOUCHES FOR NOTHING", async () => {
    const low = await AccountSimulator.liveAccount([A, B, C], 3n);
    low.at(NOW);
    await low.adoptVault(PAYROLL, [A, B, C]);
    await (await setPolicyOn(low, PAYROLL, POLICY, 528, TEST_TOKEN_BYTES, [A, B, C])).apply();
    const c = change(0n, 527);
    const bar = pureCircuits.setVaultThresholdPayload(PAYROLL, 2n);
    await low.as(low.applying(A, c)).propose(bar);
    const bid = low.proposalId(bar, c.salt);
    for (const d of [B, C]) await low.as(d).approve(bid);
    await low.as(low.applying(A, c)).setVaultThreshold(PAYROLL, 2n, bid);
    const run = await raise(low, PAYROLL, [600n], 27, { required: 2n, approvers: [A, B] });
    await clear(low, run);
    const { open, closing } = await closedByItsPayment(low, run);
    /* RED WHEN a run closed by its payment vouches below the account's threshold, which an open run never does. */
    expect(vouchingFor(low, [open, closing])).toEqual([]);
  });

  it('CHARGING A RUN WRITES OVER ITS OPEN ENTRY AND RAISES NOTHING, AS ITS TRANSACTION READS', async () => {
    const run = await raise(sim, PAYROLL, [600n], 21, { required: 2n });
    await clear(sim, run);
    const raw = transactionOfCalls([{ call: sim.lastCall, entryPoint: 'clearRun' }]);
    /* RED WHEN the cleared mark written over the run's open entry is read as raising it, so the charge could be named as the run's raise. */
    expect(
      callsOnTheAccountIn(PRE_PROOF, raw, sim.address).map((c) => [c.entryPoint, [...c.opened], [...c.closed]])
    ).toEqual([['clearRun', [], []]]);
  });

  it('ONE SIGNER CANNOT FILL A PERIOD: a run not yet approved is not charged', async () => {
    const run = await raise(sim, PAYROLL, [1_000n], 21, { approvers: [A] });
    /* RED WHEN clearRun stops asking for the run's approvals. */
    await expect(clear(sim, run)).rejects.toThrow(/not enough approvals yet/);
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toBeUndefined();
  });

  it('a run is charged only inside its window: never before it opens, so a run that can still be withdrawn is never charged', async () => {
    const early = await raise(sim, PAYROLL, [100n], 22, { from: OPENS + 7_200n, until: CLOSES + 7_200n });
    /* RED WHEN clearRun stops waiting for the window to open. */
    await expect(clear(sim, early)).rejects.toThrow(/has not started yet/);
    /* And it can still be withdrawn, uncharged. */
    await sim.as(A).cancel(early.id);
    const late = await raise(sim, PAYROLL, [100n], 23, { from: OPENS - 7_200n, until: OPENS - 3_600n });
    /* RED WHEN clearRun charges a run whose window has closed. */
    await expect(clear(sim, late)).rejects.toThrow(/the window for this run has closed/);
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toBeUndefined();
  });

  it("refuses a total or a token other than the ones the run's root commits to", async () => {
    const run = await raise(sim, PAYROLL, [500n], 24);
    /* RED WHEN clearRun stops checking the total against the root. */
    await expect(clear(sim, run, { total: 499n })).rejects.toThrow(
      /total or currency is not the one the signers approved for this run/
    );
    /* RED WHEN the token the policy is looked up by is not the token in the root. */
    await expect(clear(sim, run, { asset: OTHER_TEST_TOKEN_BYTES })).rejects.toThrow(
      /total or currency is not the one the signers approved for this run/
    );
  });

  it('A VAULT UNDER A POLICY REFUSES A TOKEN ITS POLICY DOES NOT NAME', async () => {
    const run = await raise(sim, PAYROLL, [500n], 25, { asset: OTHER_TEST_TOKEN_BYTES });
    /* RED WHEN clearRun stops requiring a policy for the run's own token. */
    await expect(clear(sim, run)).rejects.toThrow(/no spending policy for the currency this run pays in/);
    /* RED WHEN `recordPaymentFromVault` pays a vault under a policy without a charge. */
    await expect(pay(sim, run, 0)).rejects.toThrow(/charge this run to its period, then pay it/);
  });

  it('refuses a run raised with fewer approvals than its band needs', async () => {
    const run = await raise(sim, PAYROLL, [1_200n], 26, { required: 2n, approvers: [A, B, C] });
    /* RED WHEN clearRun stops comparing the run's `required` with its band. */
    await expect(clear(sim, run)).rejects.toThrow(/needs more approvals than it was raised with/);
    const ok = await raise(sim, PAYROLL, [1_200n], 27, { required: 3n, approvers: [A, B, C] });
    await clear(sim, ok);
  });

  it('refuses a total above every band', async () => {
    const run = await raise(sim, PAYROLL, [100_001n], 28, { required: 3n, approvers: [A, B, C] });
    /* RED WHEN a total past the last ceiling is read as fitting a band. */
    await expect(clear(sim, run)).rejects.toThrow(/above every band/);
  });

  it('refuses a window that leaves the period it is charged to, at either end', async () => {
    const starts = POLICY.terms.periodStart;
    const ends = starts + POLICY.terms.periodLength;
    sim.at(Number(starts) + 60);
    const across = await raise(sim, PAYROLL, [100n], 29, { from: starts - 60n, until: starts + 3_600n });
    /* RED WHEN clearRun stops refusing a window that starts before its period. */
    await expect(clear(sim, across)).rejects.toThrow(/starts before the period it is charged to/);
    sim.at(Number(ends) - 60);
    const past = await raise(sim, PAYROLL, [100n], 30, { from: ends - 3_600n, until: ends + 60n });
    /* RED WHEN clearRun stops refusing a window that ends after its period. */
    await expect(clear(sim, past)).rejects.toThrow(/ends after the period it is charged to/);
    /* And a window that ends exactly as the period does is inside it. */
    const exact = await raise(sim, PAYROLL, [100n], 31, { from: ends - 3_600n, until: ends });
    await clear(sim, exact);
  });

  it('refuses a run that takes the vault past its limit for the period, whichever signer clears it', async () => {
    const first = await raise(sim, PAYROLL, [1_000n], 32);
    await clear(sim, first);
    const second = await raise(sim, PAYROLL, [600n], 33);
    /* RED WHEN clearRun stops comparing the period's new total with its limit. */
    await expect(clear(sim, second, { spent: 1_000n, device: B })).rejects.toThrow(/past its limit for the period/);
    const third = await raise(sim, PAYROLL, [500n], 34);
    /* Another signer opens the same total: its blinding comes from the policy and the period. */
    await clear(sim, third, { spent: 1_000n, device: B });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_500n));
  });

  /* A token's private notes and public balance are one token to the ledger, so a run in either form is charged to the
   * same period and limit. The leaves differ only so that each run is one a vault could pay. */
  it("EACH FORM'S RUN IS HELD TO THE TOKEN'S ONE LIMIT, AND THE PERIOD'S SPEND IS SHARED BY BOTH FORMS", async () => {
    const PERSON = bytes(77);
    const privately = (amount: bigint, seed: number): PayoutLeafInput[] => [
      {
        details: toHex(vaultCircuits.payoutDetails(PERSON, TEST_TOKEN_BYTES, amount, bytes(seed))),
        nonce: toHex(bytes(seed + 1))
      }
    ];
    const publicly = (amount: bigint, seed: number): PayoutLeafInput[] => [
      {
        details: toHex(vaultCircuits.unshieldedPayoutDetails(PERSON, TEST_TOKEN_BYTES, amount, bytes(seed))),
        nonce: toHex(bytes(seed + 1))
      }
    ];
    /* RED WHEN either form escapes the limit: a run of one form alone past it is refused. */
    const tooMuchPublicly = await raise(sim, PAYROLL, [1_600n], 40, {
      required: 3n,
      approvers: [A, B, C],
      payments: publicly(1_600n, 700)
    });
    await expect(clear(sim, tooMuchPublicly)).rejects.toThrow(/past its limit for the period/);
    const tooMuchPrivately = await raise(sim, PAYROLL, [1_600n], 41, {
      required: 3n,
      approvers: [A, B, C],
      payments: privately(1_600n, 702)
    });
    await expect(clear(sim, tooMuchPrivately)).rejects.toThrow(/past its limit for the period/);
    /* A private run of 1,000 is charged to the period. */
    const privateRun = await raise(sim, PAYROLL, [1_000n], 42, { payments: privately(1_000n, 704) });
    await clear(sim, privateRun);
    /* RED WHEN the public run is charged to a period of its own: 600 more publicly would then pass. */
    const publicRun = await raise(sim, PAYROLL, [600n], 43, { payments: publicly(600n, 706) });
    await expect(clear(sim, publicRun, { spent: 1_000n })).rejects.toThrow(/past its limit for the period/);
    /* RED WHEN a public run is not charged at all, or not on the token's one entry: 500 more takes it to the limit, exactly. */
    const withinIt = await raise(sim, PAYROLL, [500n], 44, { payments: publicly(500n, 708) });
    await clear(sim, withinIt, { spent: 1_000n });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_500n));
    /* And with the limit reached, a private run of the token is refused too. */
    const onePrivately = await raise(sim, PAYROLL, [1n], 45, { payments: privately(1n, 710) });
    await expect(clear(sim, onePrivately, { spent: 1_500n })).rejects.toThrow(/past its limit for the period/);
  });

  it('refuses a device that says the period has been charged less than it has', async () => {
    const first = await raise(sim, PAYROLL, [1_000n], 35);
    /* RED WHEN a fresh period accepts a non-zero opening. */
    await expect(clear(sim, first, { spent: 5n })).rejects.toThrow(/the account has nothing charged to it/);
    await clear(sim, first);
    const second = await raise(sim, PAYROLL, [400n], 36);
    /* RED WHEN clearRun stops checking the stored total against what the device says. */
    await expect(clear(sim, second, { spent: 0n })).rejects.toThrow(/not what this vault has spent in the period/);
  });

  it('A RETRY OVER THE SAME TREE IN THE SAME PERIOD IS NOT CHARGED A SECOND TIME', async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 37);
    await clear(sim, run);
    await pay(sim, run, 0);
    const retry = await raiseAgain(sim, run, 38);
    /* RED WHEN the charge stops being kept per tree and period: the retry would take the period to 2,000. */
    await clear(sim, retry, { spent: 1_000n });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
    expect(sim.runHoldOf(retry.id)?.charged).toBe(true);
    /* The payee the first round paid is not paid again through the retry; the other is. */
    await expect(pay(sim, retry, 0)).rejects.toThrow(/already been made/);
    await pay(sim, retry, 1);
    /* A different tree of the same total is a different run, and is charged. */
    const other = await raise(sim, PAYROLL, [600n, 400n], 39);
    await expect(clear(sim, other, { spent: 1_000n })).rejects.toThrow(/past its limit for the period/);
  });

  it('A RETRY OVER ITS OWN TREE OF ONLY THE PEOPLE IT NAMES pays them and nobody else, and is charged nothing once its leg was charged', async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 40);
    await clear(sim, run);
    await pay(sim, run, 0);
    /* The retry's tree holds only the payee the run did not reach, with the leaf they already had. */
    const retry = await raiseRetry(sim, run, [run.payments[1]!], [400n], 41);
    /* The leg's charge already counted them: the period stays at 1,000. RED WHEN clearRun charges a retry whose leg was charged. */
    await clear(sim, retry, { spent: 1_000n, retry: retryOf(run) });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
    /* What the leg's retries have taken is kept under the leg's charge, in the leg's period's blinding. RED WHEN a free retry stops counting against its leg. */
    expect(sim.roleEntry(legChargedKeyOf(run))).toEqual(legTakenOf(400n));
    expect(sim.runHoldOf(retry.id)?.charged).toBe(true);
    /* A free retry's own tree is not marked charged, so a device counting the period does not count it. RED WHEN a free retry is marked charged by its own root. */
    expect(
      sim.roleEntry(pureCircuits.chargedKeyOf(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY), fromHex(retry.tree.root)))
    ).toBeUndefined();
    /* The payee the run already paid is not in the retry's tree at all. RED WHEN `recordPaymentFromVault` stops walking the payee's path to the root. */
    await expect(
      pay(sim, retry, 0, { details: fromHex(run.payments[0]!.details), nonce: fromHex(run.payments[0]!.nonce) })
    ).rejects.toThrow(/that payee is not in the approved run/);
    await pay(sim, retry, 0);
    /* The same leaf, so the original run cannot pay them a second time. RED WHEN a payment is recorded per run rather than per leaf. */
    await expect(pay(sim, run, 1)).rejects.toThrow(/already been made/);
  });

  it("THE RETRIES OF ONE LEG TOGETHER TAKE AT MOST THE LEG'S TOTAL without a charge", async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 46);
    await clear(sim, run);
    const first = await raiseRetry(sim, run, [run.payments[0]!], [600n], 47);
    /* RED WHEN a leg's first retry may say earlier retries took something the chain never kept. */
    await expect(clear(sim, first, { spent: 1_000n, retry: retryOf(run), taken: 100n })).rejects.toThrow(
      /the account has nothing kept for them/
    );
    await clear(sim, first, { spent: 1_000n, retry: retryOf(run) });
    /* A second retry of the same person would take the leg's retries to 1,200, past its 1,000. RED WHEN clearRun stops adding a leg's retries together against its total. */
    const second = await raiseRetry(sim, run, [run.payments[0]!], [600n], 48);
    await expect(clear(sim, second, { spent: 1_000n, retry: retryOf(run), taken: 600n })).rejects.toThrow(
      /would pay the leg's people more than the leg's total, counting the retries before it/
    );
    /* RED WHEN the stored total of a leg's retries is not checked against what the device says. */
    await expect(clear(sim, second, { spent: 1_000n, retry: retryOf(run), taken: 0n })).rejects.toThrow(
      /not what this leg's retries have taken so far/
    );
    /* Up to the leg's total is free: 600 and 400 make 1,000. */
    const third = await raiseRetry(sim, run, [run.payments[1]!], [400n], 49);
    await clear(sim, third, { spent: 1_000n, retry: retryOf(run), taken: 600n });
    expect(sim.roleEntry(legChargedKeyOf(run))).toEqual(legTakenOf(1_000n));
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
    /* The two totals are 1,000 each under one blinding, and do not show as equal. RED WHEN a leg's retries are committed under the period total's tag. */
    expect(sim.roleEntry(legChargedKeyOf(run))).not.toEqual(
      sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))
    );
  });

  it('A RETRY PAYS NO MORE THAN ITS LEG, and names only the leg its salt was raised over', async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 50);
    await clear(sim, run);
    const other = await raise(sim, PAYROLL, [100n], 51);
    await clear(sim, other, { spent: 1_000n });
    /* A retry of a leg of 100 paying 150, inside the band its approvals cover. RED WHEN clearRun stops comparing a retry's total with its leg's. */
    const bigger = await raiseRetry(sim, other, [other.payments[0]!], [150n], 52);
    await expect(clear(sim, bigger, { spent: 1_100n, retry: retryOf(other) })).rejects.toThrow(
      /would pay the leg's people more than the leg's total/
    );
    /* Raised over one leg, it cannot be cleared against another. RED WHEN clearRun stops checking the retry's salt against the leg it names. */
    const retry = await raiseRetry(sim, run, [run.payments[1]!], [100n], 53, other);
    await expect(clear(sim, retry, { spent: 1_100n, retry: retryOf(run) })).rejects.toThrow(
      /was not raised as a retry of that leg/
    );
    /* RED WHEN clearRun stops checking the leg's total against the root it names. */
    await expect(clear(sim, retry, { spent: 1_100n, retry: { ...retryOf(other), legTotal: 5_000n } })).rejects.toThrow(
      /not the one the leg's signers approved/
    );
    expect(sim.roleEntry(legChargedKeyOf(run))).toEqual(pureCircuits.chargedMark());
  });

  it('A RETRY OF A LEG CHARGED UNDER AN EARLIER POLICY is charged as a run of its own', async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 54);
    await clear(sim, run);
    const retry = await raiseRetry(sim, run, [run.payments[1]!], [400n], 55);
    const next: PolicyOpening = { ...POLICY, blinding: bytes(903) };
    await (await setPolicyOn(sim, PAYROLL, next, 512, TEST_TOKEN_BYTES, [A, B, C])).apply();
    /* Its whole total goes to the period under the new policy. RED WHEN a leg's charge under an earlier policy still makes its retries free. */
    await clear(sim, retry, { policy: next, retry: retryOf(run) });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, next))).toEqual(periodTotalOf(400n));
    /* Its own tree is marked charged in that period, so a device counting the period finds it. RED WHEN a retry charged whole is not marked by its own root. */
    expect(
      sim.roleEntry(pureCircuits.chargedKeyOf(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, next), fromHex(retry.tree.root)))
    ).toEqual(pureCircuits.chargedMark());
  });

  it('A RETRY OF A LEG CHARGED IN ANOTHER PERIOD is charged as a run of its own, to its own period', async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 56);
    await clear(sim, run);
    const next = POLICY.terms.periodStart + POLICY.terms.periodLength;
    sim.at(Number(next) + 5 * DAY);
    const later = { from: next + 4n * BigInt(DAY), until: next + 6n * BigInt(DAY) };
    const retry = await raiseRetry(sim, run, [run.payments[1]!], [400n], 57, run, later);
    /* RED WHEN a retry is free against its leg's charge in a period other than its own: period 1 would stay empty. */
    await clear(sim, retry, { period: 1n, retry: retryOf(run) });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY, 1n))).toEqual(periodTotalOf(400n, 1n));
    /* The leg's own period keeps nothing for it. RED WHEN the retry is counted against its leg in the leg's period. */
    expect(sim.roleEntry(legChargedKeyOf(run))).toEqual(pureCircuits.chargedMark());
  });

  it("A RUN IS CHARGED ONLY AS WHAT IT WAS RAISED AS: every run's salt is retrySaltOf(leg or none, fresh)", async () => {
    const run = await raise(sim, PAYROLL, [600n, 400n], 58);
    await clear(sim, run);
    /* A retry, raised over the leg, named as a run of its own. RED WHEN clearRun checks the salt of a retry only. */
    const retry = await raiseRetry(sim, run, [run.payments[1]!], [400n], 59);
    await expect(clear(sim, retry, { spent: 1_000n })).rejects.toThrow(
      /was not raised as a retry of that leg, or was raised as a retry and names none/
    );
    /* A run of its own, named as a retry of a charged leg so it would be free. RED WHEN clearRun takes a leg the run's salt does not hold. */
    const ordinary = await raise(sim, PAYROLL, [400n], 60);
    await expect(clear(sim, ordinary, { spent: 1_000n, retry: retryOf(run) })).rejects.toThrow(
      /was not raised as a retry of that leg/
    );
    /* A run raised with any other salt is charged as nothing. RED WHEN clearRun takes a salt it cannot rebuild. */
    const c = change(0n, 61);
    const tree = payoutTreeOf([{ details: toHex(bytes(61)), nonce: toHex(bytes(121)) }], [100n]);
    await sim.as(sim.applying(A, c)).proposeRun({
      root: fromHex(tree.root),
      payees: tree.payees,
      from: OPENS,
      until: CLOSES,
      vault: PAYROLL,
      required: 2n
    });
    const id = sim.proposalId(
      pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 2n),
      c.salt,
      PAYROLL
    );
    for (const a of [B]) await sim.as(sim.applying(a, c)).approve(id);
    const random: Run = {
      tree,
      id,
      c,
      payments: [],
      required: 2n,
      from: OPENS,
      until: CLOSES,
      vault: PAYROLL,
      fresh: freshOf(61)
    };
    await expect(clear(sim, random, { spent: 1_000n })).rejects.toThrow(/was not raised as a retry of that leg/);
    /* Charged as it was raised, the retry is free. RED WHEN clearRun charges a retry whose leg was charged. */
    await clear(sim, retry, { spent: 1_000n, retry: retryOf(run) });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
  });

  it("A NEW POLICY STARTS THE PERIOD AFRESH, because the period's key includes the policy", async () => {
    const run = await raise(sim, PAYROLL, [1_000n], 40);
    await clear(sim, run);
    const next: PolicyOpening = { ...POLICY, blinding: bytes(902) };
    /* All three: the first policy's highest band raised the approvals a policy change needs to three. */
    await (await setPolicyOn(sim, PAYROLL, next, 511, TEST_TOKEN_BYTES, [A, B, C])).apply();
    const again = await raise(sim, PAYROLL, [1_000n], 41);
    /* RED WHEN the period's key stops including the policy's commitment: the old total would be read. */
    await clear(sim, again, { policy: next });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, next))).toEqual(periodTotalOf(1_000n));
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
  });

  it('REFUSES ARGUMENTS THAT DO NOT REBUILD THE RUN: a cheap tree cannot clear a big run', async () => {
    const run = await raise(sim, PAYROLL, [1_400n], 43);
    const cheap = payoutTreeOf([{ details: toHex(bytes(700)), nonce: toHex(bytes(701)) }], [10n], TEST_TOKEN_BYTES);
    const state = { ...sim.applying(A, run.c), policy: POLICY, periodSpent: 0n };
    /* RED WHEN clearRun stops rebuilding the run's id from what it is given. */
    await expect(
      sim.as(state).clearRun({
        proposal: run.id,
        vault: run.vault,
        root: fromHex(cheap.root),
        payees: cheap.payees,
        from: run.from,
        until: run.until,
        required: run.required,
        salt: run.c.salt,
        top: cheap.top,
        total: cheap.total,
        period: 0n,
        fresh: run.fresh
      })
    ).rejects.toThrow(/that is not this run, or you were not given it/);
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toBeUndefined();
    expect(sim.runHoldOf(run.id)?.charged).toBe(false);
  });

  it('A LATER PERIOD IS ITS OWN: a window in period 0 is refused for period 1, and period 1 is charged apart', async () => {
    const now = await raise(sim, PAYROLL, [1_000n], 44);
    /* RED WHEN a period's start stops being its index times the period's length. */
    await expect(clear(sim, now, { period: 1n })).rejects.toThrow(/starts before the period it is charged to/);
    await clear(sim, now);
    const next = POLICY.terms.periodStart + POLICY.terms.periodLength;
    sim.at(Number(next) + 5 * DAY);
    const later = await raise(sim, PAYROLL, [1_000n], 45, {
      from: next + 4n * BigInt(DAY),
      until: next + 6n * BigInt(DAY)
    });
    /* RED WHEN the period's key leaves out the period: period 0's total would be read here. */
    await clear(sim, later, { period: 1n });
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY, 1n))).toEqual(periodTotalOf(1_000n, 1n));
    /* RED WHEN the period's blinding leaves out the period. */
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY, 1n))).not.toEqual(periodTotalOf(1_000n, 0n));
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
  });

  it("refuses an opening that is not the vault's policy", async () => {
    const run = await raise(sim, PAYROLL, [100n], 42);
    /* RED WHEN clearRun stops checking the opening against the stored commitment. */
    await expect(
      clear(sim, run, { policy: { ...POLICY, terms: { ...POLICY.terms, periodLimit: 10n ** 12n } } })
    ).rejects.toThrow(/does not hold that policy as the chain names it/);
  });
});

describe("the receipt step with a policy: only a cleared run of the vault's own, at the approvals it needs", () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
  });

  it('A VAULT WITH NO POLICY IS PAID AS TODAY, and one with a policy only once a run is cleared', async () => {
    const today = await raise(sim, TREASURY, [100n], 50);
    /* RED WHEN a vault with no marker is asked for a charge. */
    await pay(sim, today, 0);

    await (await setPolicyOn(sim, PAYROLL, POLICY, 512)).apply();
    const run = await raise(sim, PAYROLL, [100n, 200n], 51);
    /* RED WHEN the step stops asking a vault under a policy for a cleared run. */
    await expect(pay(sim, run, 0)).rejects.toThrow(/charge this run to its period, then pay it/);
    await clear(sim, run);
    await pay(sim, run, 0);
    await pay(sim, run, 1);
    expect([paidLeaf(sim, run, 0), paidLeaf(sim, run, 1)]).toEqual([true, true]);
  });

  it('A VAULT UNDER A POLICY DOES NOT PAY A COMPANY-WIDE RUN', async () => {
    await (await setPolicyOn(sim, PAYROLL, POLICY, 513)).apply();
    const inner = bytes(60);
    const payments = [{ details: toHex(pureCircuits.companyWideDetailsOf(inner, PAYROLL)), nonce: toHex(bytes(61)) }];
    const tree = payoutTreeOf(payments, [100n]);
    const c = runChange(60);
    const company = pureCircuits.companyWide();
    await sim
      .as(sim.applying(A, c))
      .proposeRun({ root: fromHex(tree.root), payees: 1n, from: OPENS, until: CLOSES, vault: company });
    const id = sim.proposalId(pureCircuits.runPayload(fromHex(tree.root), 1n, OPENS, CLOSES, 0n), c.salt, company);
    for (const a of [B]) await sim.as(sim.applying(a, c)).approve(id);
    const claim = (payer: Uint8Array) =>
      sim.as(sim.applying(A, c)).recordPaymentFromVault({
        proposal: id,
        vault: company,
        payingVault: payer,
        root: fromHex(tree.root),
        payees: 1n,
        from: OPENS,
        until: CLOSES,
        salt: c.salt,
        details: inner,
        nonce: fromHex(payments[0]!.nonce),
        ...sumArgsOf(tree, 0)
      });
    /* RED WHEN a vault under a policy may pay a run no period was charged for. */
    await expect(claim(PAYROLL)).rejects.toThrow(/has a spending policy, so it pays only its own runs/);
    /* And a company-wide run cannot be cleared: no policy can be set on the company. */
    await expect(
      clear(sim, {
        tree,
        id,
        c,
        payments,
        required: 0n,
        from: OPENS,
        until: CLOSES,
        vault: company,
        fresh: freshOf(60)
      })
    ).rejects.toThrow(/no spending policy for the currency this run pays in/);
  });

  it("A RUN'S REQUIRED APPROVALS ARE HELD FROM ITS RAISING AND COMPARED AT EVERY PAYMENT", async () => {
    const run = await raise(sim, PAYROLL, [100n], 52, { required: 3n });
    /* RED WHEN propose stops folding the run's `required` into the bar it holds. */
    expect(sim.holdOf(run.id)?.needed).toBe(3n);
    /* RED WHEN the step reads neither the hold nor `required`: two approvals would pay a run raised needing three. */
    await expect(pay(sim, run, 0)).rejects.toThrow(/not enough approvals yet/);
    await sim.as(sim.applying(C, run.c)).approve(run.id);
    /* RED WHEN `required` stops being part of the run's identity: a payment claiming less would be accepted. */
    await expect(pay(sim, run, 0, { required: 2n })).rejects.toThrow(/that is not this run, or you were not given it/);
    await pay(sim, run, 0);
    expect(paidLeaf(sim, run, 0)).toBe(true);
  });

  it("a run needing fewer approvals than its vault still needs the vault's bar", async () => {
    const run = await raise(sim, PAYROLL, [100n], 53, { required: 1n, approvers: [A] });
    /* RED WHEN `required` below the vault's bar lowers the bar. */
    expect(sim.holdOf(run.id)?.needed).toBe(2n);
    await expect(pay(sim, run, 0)).rejects.toThrow(/not enough approvals yet/);
  });
});

describe("a policy's highest band is a bar for changing who is seated, and a charged run is never held", () => {
  let sim: AccountSimulator;
  beforeEach(async () => {
    sim = await live();
  });
  const E = privateStateFor(9);
  const bar = () =>
    sim.ledger.thresholds.member(pureCircuits.policyBarKey())
      ? sim.ledger.thresholds.lookup(pureCircuits.policyBarKey())
      : undefined;
  /** POLICY with `most` approvals in band `at` and one in every other band. */
  const withMost = (most: bigint, at: number, blinding: number): PolicyOpening => ({
    ...POLICY,
    terms: { ...POLICY.terms, bands: POLICY.terms.bands.map((b, i) => ({ ...b, approvals: i === at ? most : 1n })) },
    blinding: bytes(blinding)
  });
  /** Raises a governance change from A over `payload` (which counts as A's approval), approved by `approvers`. */
  const raiseGov = async (payload: Uint8Array, seed: number, approvers = [A, B]) => {
    const c = change(0n, seed);
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    for (const a of approvers.filter((d) => d !== A)) await sim.as(a).approve(id);
    return { id, c };
  };

  it('SETTING A POLICY RAISES THE APPROVALS A POLICY CHANGE NEEDS, AND SO ANY CHANGE OF WHO IS SEATED, TO ITS HIGHEST BAND', async () => {
    expect(bar()).toBeUndefined();
    await (await setPolicyOn(sim, PAYROLL, POLICY, 701)).apply();
    /* RED WHEN setPolicy stops raising the bar to its highest band. */
    expect(bar()).toBe(3n);
    /* A and B, at the account threshold of two, re-seat C's leaf as one they hold: it would give them the band of three. */
    const { id, c } = await raiseGov(pureCircuits.reseatPayload(sim.leafOf(C), sim.leafOf(E), A_RETIREMENT), 702);
    const apply = () => sim.as(sim.applying(A, c)).reseatSigner(sim.leafOf(C), sim.leafOf(E), id);
    await expect(apply()).rejects.toThrow(/needs as many approvals as a policy change needs/);
    await sim.as(C).approve(id);
    await apply();
  });

  for (const at of [0, 1, 2]) {
    it(`THE HIGHEST BAND RAISES THE BAR WHEREVER IT SITS: in band ${at}`, async () => {
      await (await setPolicyOn(sim, PAYROLL, withMost(3n, at, 910 + at), 703 + at)).apply();
      /* RED WHEN setPolicy reads one band rather than the highest of the four. */
      expect(bar()).toBe(3n);
    });
  }

  it('a policy whose bands are all within the bar leaves it, and a later lower policy never lowers it', async () => {
    /* At a threshold of one, so a band of two lies between the threshold and the bar a policy raised. */
    sim = await live([A, B, C], 1n);
    await (await setPolicyOn(sim, PAYROLL, withMost(1n, 3, 915), 707)).apply();
    /* With no bar stored, a band at the threshold standing in for it is written as the bar.
     * RED WHEN an unset bar is read as the threshold when a policy raises it: nothing is written. */
    expect(bar()).toBe(1n);
    await (await setPolicyOn(sim, PAYROLL, POLICY, 708)).apply();
    await (await setPolicyOn(sim, PAYROLL, withMost(2n, 3, 916), 709, TEST_TOKEN_BYTES, [A, B, C])).apply();
    /* RED WHEN setPolicy compares its highest band with the account's threshold rather than the bar. */
    expect(bar()).toBe(3n);
  });

  it('A BAND AT THE THRESHOLD IS WRITTEN AS THE BAR, SO LOWERING THE THRESHOLD LATER LEAVES IT GUARDED', async () => {
    /* At a threshold of three, so the band of three is not above the threshold standing in for the bar. */
    const raiseIt = await raiseGov(pureCircuits.setThresholdPayload(3n), 720, [A, B]);
    await sim.as(sim.applying(A, raiseIt.c)).setThreshold(3n, raiseIt.id);
    await (await setPolicyOn(sim, PAYROLL, POLICY, 721, TEST_TOKEN_BYTES, [A, B, C])).apply();
    /* RED WHEN setPolicy writes its highest band only above the threshold standing in for an unset bar. */
    expect(bar()).toBe(3n);
    const lower = await raiseGov(pureCircuits.setThresholdPayload(2n), 722, [A, B, C]);
    await sim.as(sim.applying(A, lower.c)).setThreshold(2n, lower.id);
    const { id, c } = await raiseGov(pureCircuits.reseatPayload(sim.leafOf(C), sim.leafOf(E), A_RETIREMENT), 723);
    await expect(sim.as(sim.applying(A, c)).reseatSigner(sim.leafOf(C), sim.leafOf(E), id)).rejects.toThrow(
      /needs as many approvals as a policy change needs/
    );
  });

  it('REFUSES A POLICY ON A VAULT THE COMPANY HAS NOT ADOPTED, and the bar does not move', async () => {
    const STRANGER = bytes(0xc3);
    const set = await setPolicyOn(sim, STRANGER, POLICY, 724);
    /* RED WHEN setPolicy accepts a vault never adopted: its highest band would raise the bar for every change of who is seated. */
    await expect(set.apply()).rejects.toThrow(/that is not a vault this company holds; adopt the vault first/);
    expect(bar()).toBeUndefined();
  });

  it('refuses a band needing more approvals than the company has signers', async () => {
    const set = await setPolicyOn(sim, PAYROLL, withMost(4n, 3, 917), 710);
    /* RED WHEN setPolicy stops comparing its highest band with the signers. */
    await expect(set.apply()).rejects.toThrow(
      /a band of that policy needs more approvals than the company has signers/
    );
    expect(bar()).toBeUndefined();
  });

  it('refuses a device that does not hold the policy the signers approved', async () => {
    const set = await setPolicyOn(sim, PAYROLL, POLICY, 711);
    const c = change(0n, 711);
    /* RED WHEN setPolicy stops checking the opening against the commitment approved. */
    await expect(
      sim.as({ ...sim.applying(A, c), policy: withMost(1n, 3, 918) }).setPolicy(PAYROLL, set.commitment, set.id)
    ).rejects.toThrow(/does not hold that policy as the chain names it/);
  });

  it('NO REMOVAL LEAVES FEWER SIGNERS THAN THE HIGHEST BAND', async () => {
    await (await setPolicyOn(sim, PAYROLL, POLICY, 712)).apply();
    const one = await raiseGov(removalPayloadFor(sim.leafOf(C)), 713, [A, B, C]);
    /* RED WHEN setPolicy stops raising the bar: two signers would be left for a band of three. */
    await expect(sim.as(sim.applying(A, one.c)).removeSigner(sim.leafOf(C), one.id)).rejects.toThrow(
      /that would leave fewer signers than a policy change needs/
    );
  });

  it('A RUN CHARGED TO ITS PERIOD CANNOT BE HELD', async () => {
    await (await setPolicyOn(sim, PAYROLL, POLICY, 714)).apply();
    const run = await raise(sim, PAYROLL, [1_000n], 70);
    await clear(sim, run);
    /* RED WHEN holdRun stops refusing a run already charged: it would stay charged with nothing paid. */
    await expect(sim.as(C).holdRun(run.id)).rejects.toThrow(
      /that run has already been charged to its period, so it can no longer be held/
    );
    await pay(sim, run, 0);
  });

  it('a held run is never charged, so raised again it is charged once', async () => {
    await (await setPolicyOn(sim, PAYROLL, POLICY, 715)).apply();
    const run = await raise(sim, PAYROLL, [1_000n], 72);
    await sim.as(C).holdRun(run.id);
    /* RED WHEN clearRun stops refusing a held run. */
    await expect(clear(sim, run)).rejects.toThrow(/a signer has held that run, so it cannot be charged or paid/);
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toBeUndefined();
    /* Its window passes, it closes, and the same tree is raised again in a later window of the same period. */
    sim.at(Number(CLOSES) + 3_600);
    await sim.closeDeadProposal(run.id);
    const from = CLOSES + 3_000n;
    const again = await raise(sim, PAYROLL, [1_000n], 72, { from, until: from + 7_200n, payments: run.payments });
    /* RED WHEN the close is not awaited: the raise reads the run still open and its write undoes the close. */
    expect(sim.isOpen(run.id)).toBe(false);
    await clear(sim, again);
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
  });
});

describe('what setting a policy and charging a run publish', () => {
  /* Numbers no other field of these calls holds, so a hit names one of them. */
  const PRIVATE_POLICY: PolicyOpening = {
    terms: {
      bands: [
        { ceiling: 5_432_109n, approvals: 2n },
        { ceiling: 6_000_001n, approvals: 3n },
        { ceiling: 7_000_003n, approvals: 3n },
        { ceiling: 8_000_005n, approvals: 3n }
      ],
      periodLimit: 9_876_543n,
      periodStart: BigInt(NOW - 10 * DAY),
      periodLength: BigInt(30 * DAY)
    },
    blinding: bytes(903)
  };
  const TOTAL = 1_111_111n;

  it('setPolicy publishes the vault, where its policy sits, the commitment and the marker, and nothing of the policy or its token', async () => {
    const sim = await live();
    const set = await setPolicyOn(sim, PAYROLL, PRIVATE_POLICY, 520);
    const tape = Transcript.watch(sim.contract).clear();
    await set.apply();
    const t = tape.last;
    tape.stop();
    t.assertNotVacuous();
    /* RED WHEN setPolicy stops writing any of these where the chain can read them. */
    t.assertPublishes({
      "the policy's key": policyKeyOf(PAYROLL, TEST_TOKEN_BYTES),
      "the policy's commitment": set.commitment,
      "the marker's key": pureCircuits.policyOnKeyOf(PAYROLL),
      /* RED WHEN setPolicy stops checking the vault is one the company holds, which reads it. */
      'the vault': PAYROLL
    });
    /* RED WHEN the token, its key, the policy's terms or its blinding reach the transcript. The vault is published:
     * the check that the company holds it reads it, and its address was public already. */
    t.assertAbsent({
      'the token': TEST_TOKEN_BYTES,
      "the token's blinded key": assetKeyOf(TEST_TOKEN_BYTES),
      "the policy's blinding": PRIVATE_POLICY.blinding,
      'the period limit': PRIVATE_POLICY.terms.periodLimit,
      'the first ceiling': PRIVATE_POLICY.terms.bands[0]!.ceiling
    });
  });

  it("clearRun publishes the run, the vault, the period's key and its new total's commitment, and not the total, the tree or the policy", async () => {
    const sim = await live();
    await (await setPolicyOn(sim, PAYROLL, PRIVATE_POLICY, 521)).apply();
    const run = await raise(sim, PAYROLL, [TOTAL], 522);
    const tape = Transcript.watch(sim.contract).clear();
    await clear(sim, run, { policy: PRIVATE_POLICY });
    const t = tape.last;
    tape.stop();
    t.assertNotVacuous();
    const periodKey = periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, PRIVATE_POLICY);
    /* RED WHEN clearRun stops writing any of these where the chain can read them. */
    t.assertPublishes({
      'the run': run.id,
      'the vault': PAYROLL,
      "the policy's key": policyKeyOf(PAYROLL, TEST_TOKEN_BYTES),
      "the period's key": periodKey,
      "the period's new total, committed": periodTotalOf(TOTAL),
      'the record that this tree was charged': pureCircuits.chargedKeyOf(periodKey, fromHex(run.tree.root))
    });
    /* RED WHEN the run's total, its tree, its salt, its token or the policy's terms reach the transcript. */
    t.assertAbsent({
      "the run's total": TOTAL,
      "the run's root": fromHex(run.tree.root),
      "the run's salt": run.c.salt,
      'the token': TEST_TOKEN_BYTES,
      "the token's blinded key": assetKeyOf(TEST_TOKEN_BYTES),
      "the policy's blinding": PRIVATE_POLICY.blinding,
      'the period limit': PRIVATE_POLICY.terms.periodLimit,
      "the payee's leaf": fromHex(run.tree.leaves[0]!)
    });
  });
});

describe("a policy's periods, the company's one asset blinding, the newest pay key and the brake", () => {
  it('REFUSES a policy whose periods last no time, which would strand every run on its vault', async () => {
    const sim = await live();
    const none = { ...POLICY, terms: { ...POLICY.terms, periodLength: 0n } };
    /* RED WHEN setPolicy accepts a period of zero seconds. */
    await expect((await setPolicyOn(sim, PAYROLL, none, 601)).apply()).rejects.toThrow(
      /a policy's periods must last at least one second/
    );
    expect(sim.roleEntry(policyKeyOf(PAYROLL, TEST_TOKEN_BYTES))).toBeUndefined();
  });

  it("REFUSES a device whose pay key does not open the company's first, so each currency has one policy per vault", async () => {
    const sim = await live();
    const c = change(0n, 602);
    const commitment = pureCircuits.policyCommitmentOf(POLICY);
    const otherKey = bytes(602);
    const otherAssetKey = pureCircuits.assetKeyOf(TEST_TOKEN_BYTES, pureCircuits.assetBlindingOf(otherKey));
    const payload = pureCircuits.setPolicyPayload(PAYROLL, otherAssetKey, commitment);
    await sim.as(sim.applying(A, c)).propose(payload);
    const id = sim.proposalId(payload, c.salt);
    await sim.as(B).approve(id);
    /* RED WHEN setPolicy takes the asset blinding from the device: a second key for one currency would split its limit. */
    await expect(
      sim.as({ ...sim.applying(A, c), policy: POLICY, payKeys: { '0': otherKey } }).setPolicy(PAYROLL, commitment, id)
    ).rejects.toThrow(/this device does not hold the company's pay key/);
    await (await setPolicyOn(sim, PAYROLL, POLICY, 603)).apply();
    /* RED WHEN the policy is kept under any asset key but the one derived from the company's first pay key. */
    expect(sim.roleEntry(policyKeyOf(PAYROLL, TEST_TOKEN_BYTES))).toEqual(commitment);
  });

  it('writes every total under the newest pay key, whatever blinding the device hands in', async () => {
    const sim = await live();
    await (await setPolicyOn(sim, PAYROLL, POLICY, 604)).apply();
    const run = await raise(sim, PAYROLL, [1_000n], 605);
    await clear(sim, run, { blinding: bytes(77) });
    /* RED WHEN a charge writes its total under the blinding a device supplies: a caller could freeze the vault's charges. */
    expect(sim.roleEntry(periodKeyOf(PAYROLL, TEST_TOKEN_BYTES, POLICY))).toEqual(periodTotalOf(1_000n));
  });

  it('UNDER THE BRAKE a charged run pays, and a run not yet charged is neither charged nor paid', async () => {
    const sim = await live();
    await (await setPolicyOn(sim, PAYROLL, POLICY, 606)).apply();
    const charged = await raise(sim, PAYROLL, [500n], 607);
    await clear(sim, charged);
    const waiting = await raise(sim, PAYROLL, [400n], 608);
    await sim.as(A).pullBrake(PAYROLL, BigInt(NOW) + 3_600n);
    /* RED WHEN a payment of a run already charged reads the brake as pausing it. */
    await pay(sim, charged, 0);
    expect(paidLeaf(sim, charged, 0)).toBe(true);
    /* RED WHEN clearRun stops reading the brake: a paused run could be charged and then pass as charged. */
    await expect(clear(sim, waiting, { spent: 500n })).rejects.toThrow(/the brake is on/);
  });
});
