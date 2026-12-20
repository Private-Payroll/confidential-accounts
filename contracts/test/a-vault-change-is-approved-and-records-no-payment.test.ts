/** A change to a vault that moves no money (`approveVaultChange`) is approved once, at that vault's payment bar, called
 * by the vault itself, and records no payment. */
import { describe, expect, it } from 'vitest';

import { paymentsInAccountState } from '../../apps/wallet/src/chain/company-label-on-chain.js';
import { fromHex, toHex } from '../../src/core/crypto.js';
import { type PayoutLeafInput } from '../../src/midnight/payout-tree.js';
import { pureCircuits } from '../managed/contract/index.js';
import {
  AccountSimulator,
  type Change,
  change,
  payoutTreeOf,
  privateStateFor,
  removalPayloadFor,
  retirePayloadOf,
  sumArgsOf
} from './simulator.js';

const A = privateStateFor(1);
const B = privateStateFor(2);
const C = privateStateFor(3);

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

const NOW = 1_800_000_000;
const OPENS = BigInt(NOW - 3_600);
const CLOSES = BigInt(NOW + 3_600);

const PAYROLL = bytes(0xa1);
const TREASURY = bytes(0xb2);
const STRANGER = bytes(0xc3);

const live = async (devices = [A, B], threshold = 2n) => {
  const sim = await AccountSimulator.liveAccount(devices, threshold);
  sim.at(NOW);
  return sim;
};

/** A run of change leaves, each carrying no amount, naming `vault`, approved by `approvers` (the first by raising it). */
const approvedChanges = async (
  sim: AccountSimulator,
  vault: Uint8Array,
  leaves: PayoutLeafInput[],
  c: Change,
  approvers = [A, B]
) => {
  const tree = payoutTreeOf(
    leaves,
    leaves.map(() => 0n)
  );
  await sim.as(sim.applying(approvers[0]!, c)).proposeRun({
    root: fromHex(tree.root),
    payees: tree.payees,
    from: OPENS,
    until: CLOSES,
    vault
  });
  const id = sim.proposalId(pureCircuits.runPayload(fromHex(tree.root), tree.payees, OPENS, CLOSES, 0n), c.salt, vault);
  for (const a of approvers.slice(1)) await sim.as(sim.applying(a, c)).approve(id);
  return { tree, id };
};

const ask = (
  run: Awaited<ReturnType<typeof approvedChanges>>,
  leaves: PayoutLeafInput[],
  vault: Uint8Array,
  c: Change,
  i: number,
  payingVault?: Uint8Array
) => {
  const { asset, path } = sumArgsOf(run.tree, i);
  return {
    proposal: run.id,
    vault,
    payingVault,
    root: fromHex(run.tree.root),
    payees: run.tree.payees,
    from: OPENS,
    until: CLOSES,
    salt: c.salt,
    details: fromHex(leaves[i]!.details),
    nonce: fromHex(leaves[i]!.nonce),
    asset,
    path
  };
};

const oneChange = (seed: number): PayoutLeafInput[] => [
  { details: toHex(bytes(seed)), nonce: toHex(bytes(seed + 100)) }
];

/** Everything the account records as paid, as hex, sorted. */
const paidRecord = (sim: AccountSimulator) => [...sim.ledger.movements].map(hex).sort();

/** Every vault change the account records as carried, as hex, sorted. */
const changeRecord = (sim: AccountSimulator) => [...sim.ledger.vaultChanges].map(hex).sort();

const setBar = async (sim: AccountSimulator, vault: Uint8Array, to: bigint, seed: number) => {
  const tc = change(0n, seed);
  const bar = pureCircuits.setVaultThresholdPayload(vault, to);
  await sim.as(sim.applying(A, tc)).propose(bar);
  const bid = sim.proposalId(bar, tc.salt);
  await sim.as(B).approve(bid);
  await sim.as(sim.applying(A, tc)).setVaultThreshold(vault, to, bid);
};

describe('an approved change to a vault records no payment', () => {
  it("THE HEADLINE: a change approved at the vault's bar leaves the record of payments exactly as it was", async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(5);
    const c = change(0n, 51);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    const before = paidRecord(sim);
    const entries = paymentsInAccountState(sim.ledger, []).entries;
    const out = await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0));
    const leaf = pureCircuits.payoutLeaf(fromHex(leaves[0]!.details), fromHex(leaves[0]!.nonce));
    /* RED WHEN the step writes any mark into the record of payments, its own change mark included. */
    expect(paidRecord(sim)).toEqual(before);
    /* RED WHEN a device reading the account counts a change as a payment's entry. */
    expect(paymentsInAccountState(sim.ledger, []).entries).toBe(entries);
    /* RED WHEN the step records no mark of its own for the change. */
    expect(changeRecord(sim)).toEqual([hex(pureCircuits.changedMovementOf(leaf))]);
    expect(sim.ledger.movements.member(pureCircuits.paidMovementOf(leaf))).toBe(false);
    expect(sim.ledger.movements.member(pureCircuits.paidOnceOf(fromHex(leaves[0]!.nonce)))).toBe(false);
    /* RED WHEN the step returns anything but the removal count the run was raised at. */
    expect(out).toBe(0n);
  });

  it('A CHANGE IS CARRIED ONCE: the same leaf again is refused, and leaves the run as it was', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = [...oneChange(8), ...oneChange(9)];
    const c = change(0n, 81);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0));
    const before = changeRecord(sim);
    /* RED WHEN a change leaf may be carried again: it would spend the run's uses and close it before its other leaves. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).rejects.toThrow(
      /that change has already been made/
    );
    expect(changeRecord(sim)).toEqual(before);
    expect(paidRecord(sim)).toEqual([]);
    expect(sim.ledger.proposals.member(run.id)).toBe(true);
  });

  it('A CHANGE IS NEVER RECORDED AS A PAYMENT OF NOTHING: a payment checks its place as a batch place is checked', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(11);
    const c = change(0n, 111);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    /* RED WHEN a single payment skips the place check a batch place gets: a zero leaf would mark a person paid. */
    await expect(
      sim.as(sim.applying(A, c)).recordPaymentFromVault({ ...ask(run, leaves, PAYROLL, c, 0), amount: 0n })
    ).rejects.toThrow(/a batch place either pays someone something or is unused and pays nothing/);
    expect(sim.ledger.movements.size()).toBe(0n);
  });

  it('returns the removal count the run was raised at, read before its last change closes it', async () => {
    const sim = await live([A, B, C], 2n);
    await sim.adoptVault(PAYROLL, [A, B]);
    const r = change(0n, 91);
    const removal = removalPayloadFor(sim.leafOf(C));
    await sim.as(sim.applying(A, r)).propose(removal);
    const rid = sim.proposalId(removal, r.salt);
    await sim.as(B).approve(rid);
    await sim.as(sim.applying(A, r)).removeSignerAndSetThreshold(sim.leafOf(C), 0n, rid);
    const leaves = oneChange(10);
    const c = change(0n, 92);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    /* RED WHEN the count is read after the run closes, or from the account's count now and not the run's. */
    expect(await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).toBe(1n);
  });

  it('takes, mints, sends and claims nothing', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(6);
    const c = change(0n, 61);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0));
    const fx = sim.lastEffects;
    /* RED WHEN the step takes, mints, sends or claims anything. */
    expect([...fx.unshieldedInputs]).toEqual([]);
    expect([...fx.unshieldedMints]).toEqual([]);
    expect([...fx.unshieldedOutputs]).toEqual([]);
    expect([...fx.claimedUnshieldedSpends]).toEqual([]);
    expect([...fx.claimedShieldedSpends]).toEqual([]);
  });

  it('A RUN OF CHANGES CLOSES WHEN ITS LAST CHANGE IS USED, not at the end of its window, and records no payment', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(7);
    const c = change(0n, 71);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0));
    /* RED WHEN a run of one change is left open once that change is used. */
    expect(sim.ledger.proposals.member(run.id)).toBe(false);
    expect(sim.ledger.proposalState.member(run.id)).toBe(false);
    /* RED WHEN the same approval is taken again once its run is closed. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).rejects.toThrow(
      /there is no open proposal with that id/
    );
    /* RED WHEN the change writes a mark into the record of payments: its own mark goes to the record of changes. */
    expect(sim.ledger.movements.size()).toBe(0n);
    expect(sim.ledger.vaultChanges.size()).toBe(1n);
  });

  it('A RUN OF TWO CHANGES STAYS OPEN AFTER THE FIRST, and closes after the second', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = [...oneChange(8), ...oneChange(9)];
    const c = change(0n, 72);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0));
    /* RED WHEN a run closes before every one of its changes is used: the second could never be made. */
    expect(sim.ledger.proposals.member(run.id)).toBe(true);
    /* RED WHEN the first change is not counted. */
    expect(sim.ledger.uses.lookup(run.id).read()).toBe(1n);
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 1));
    /* RED WHEN the run is not closed once the count reaches its leaves. */
    expect(sim.ledger.proposals.member(run.id)).toBe(false);
    /* RED WHEN the count of changes used is left behind once the run closes. */
    expect(sim.ledger.uses.member(run.id)).toBe(false);
  });

  it('A RUN OF CHANGES CANNOT BE HELD ONCE ONE OF ITS CHANGES IS APPLIED, and its next change is still made', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = [...oneChange(10), ...oneChange(11), ...oneChange(12)];
    const c = change(0n, 73);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0));
    /* RED WHEN the change step stops counting its use: B's hold below would be placed. */
    expect(sim.ledger.uses.lookup(run.id).read()).toBe(1n);
    /* RED WHEN a use is read as a hold: the second change would be refused. */
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 1));
    /* RED WHEN holdRun's paid-from refusal goes: it is then refused for another reason. */
    await expect(sim.as(sim.applying(B, c)).holdRun(run.id)).rejects.toThrow(
      /a payment or a change from that run has already been made, so it can no longer be held/
    );
    await sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 2));
    expect(sim.ledger.proposals.member(run.id)).toBe(false);
  });
});

describe('who a change can be approved for, and at what bar', () => {
  it('A VAULT THE ACCOUNT NEVER ADOPTED is refused, even on a run approved naming it', async () => {
    const sim = await live();
    const leaves = oneChange(8);
    const c = change(0n, 81);
    const run = await approvedChanges(sim, STRANGER, leaves, c);
    /* RED WHEN the step stops reading `vaults`. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, STRANGER, c, 0))).rejects.toThrow(
      /not a vault this company holds/
    );
  });

  it('A RETIRED VAULT is admitted: it may still hold private money, and its secret changes with the others', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(9);
    const c = change(0n, 91);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    const rc = change(0n, 92);
    const retire = retirePayloadOf(PAYROLL);
    await sim.as(sim.applying(A, rc)).propose(retire);
    const rid = sim.proposalId(retire, rc.salt);
    await sim.as(B).approve(rid);
    await sim.retireVault(rid, PAYROLL, rc.salt);
    expect(sim.adopted(PAYROLL)).toBe(false);
    /* RED WHEN the step goes back to "holds now": a funded retired vault's secret could then never change after a removal. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).resolves.toBeDefined();
    expect(sim.ledger.proposals.member(run.id)).toBe(false);
  });

  it("A RUN BELOW THE VAULT'S OWN THRESHOLD is refused", async () => {
    const sim = await live([A, B, C], 2n);
    await sim.adoptVault(TREASURY, [A, B]);
    await setBar(sim, TREASURY, 3n, 93);
    const leaves = oneChange(10);
    const c = change(0n, 101);
    /* Approved by two, against a vault that needs three. */
    const run = await approvedChanges(sim, TREASURY, leaves, c, [A, B]);
    /* RED WHEN the step stops asking the bar a payment from that vault needs. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, TREASURY, c, 0))).rejects.toThrow(
      /not enough approvals yet/
    );
    /* And the third approval is what lets it through. */
    await sim.as(sim.applying(C, c)).approve(run.id);
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, TREASURY, c, 0))
    ).resolves.toBeDefined();
  });

  it('A RUN FOR ANOTHER VAULT cannot change this one', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.adoptVault(TREASURY, [A, B], 393);
    const leaves = oneChange(11);
    const c = change(0n, 111);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    /* RED WHEN the step stops requiring the changed vault to be the run's vault. */
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0, TREASURY))
    ).rejects.toThrow(/that run is for another vault/);
  });

  it('A GOVERNANCE PROPOSAL changes no vault', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const NO_VAULT = pureCircuits.noVault();
    const leaves = oneChange(12);
    const c = change(0n, 121);
    const tree = payoutTreeOf(leaves, [0n]);
    /* RED WHEN the step stops refusing `noVault()` before anything else. */
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange({
        proposal: bytes(1),
        vault: NO_VAULT,
        payingVault: PAYROLL,
        root: fromHex(tree.root),
        payees: 1n,
        from: OPENS,
        until: CLOSES,
        salt: c.salt,
        details: fromHex(leaves[0]!.details),
        nonce: fromHex(leaves[0]!.nonce),
        asset: sumArgsOf(tree, 0).asset,
        path: sumArgsOf(tree, 0).path
      })
    ).rejects.toThrow(/a governance proposal pays or changes nothing/);
  });

  it('A LEAF NOT IN THE RUN, OR ONE CARRYING AN AMOUNT, is refused', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(13);
    const c = change(0n, 131);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    /* RED WHEN the step stops checking the leaf against the approved root. */
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange({
        ...ask(run, leaves, PAYROLL, c, 0),
        details: bytes(99)
      })
    ).rejects.toThrow(/that change is not in the approved run/);
    /* A payment's leaf, at an amount, is not a change: the step checks it at zero. */
    const paying = payoutTreeOf(leaves);
    const pc = change(0n, 132);
    await sim.as(sim.applying(A, pc)).proposeRun({
      root: fromHex(paying.root),
      payees: paying.payees,
      from: OPENS,
      until: CLOSES,
      vault: PAYROLL
    });
    const pid = sim.proposalId(
      pureCircuits.runPayload(fromHex(paying.root), paying.payees, OPENS, CLOSES, 0n),
      pc.salt,
      PAYROLL
    );
    await sim.as(sim.applying(B, pc)).approve(pid);
    /* RED WHEN the step reads the leaf's amount from its caller rather than taking zero. */
    await expect(
      sim.as(sim.applying(A, pc)).approveVaultChange(ask({ tree: paying, id: pid }, leaves, PAYROLL, pc, 0))
    ).rejects.toThrow(/that change is not in the approved run/);
  });

  it('A HELD RUN is refused until its hold is released', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(14);
    const c = change(0n, 141);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    await sim.as(sim.applying(B, c)).holdRun(run.id);
    /* RED WHEN the step stops reading the run's hold. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).rejects.toThrow(
      /a signer has held that run/
    );
  });

  it("A TREE OF ONE'S OWN CANNOT RIDE ANOTHER RUN'S APPROVALS: the run is rebuilt from its parts and must be the one approved", async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(17);
    const c = change(0n, 171);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    /* Somebody's own one-leaf tree, carrying a change nobody approved, presented under the approved run's id. */
    const forged = oneChange(18);
    const theirs = payoutTreeOf(forged, [0n]);
    /* RED WHEN the step stops rebuilding the proposal's id from the run it is handed: any approved id would then approve any change. */
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange(ask({ tree: theirs, id: run.id }, forged, PAYROLL, c, 0))
    ).rejects.toThrow(/that is not this run, or you were not given it/);
    /* Nor another window, or another salt, on the same id. */
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange({ ...ask(run, leaves, PAYROLL, c, 0), until: CLOSES + 1n })
    ).rejects.toThrow(/that is not this run, or you were not given it/);
    await expect(
      sim.as(sim.applying(A, c)).approveVaultChange({ ...ask(run, leaves, PAYROLL, c, 0), salt: bytes(0x5a) })
    ).rejects.toThrow(/that is not this run, or you were not given it/);
    /* The control: the run as approved is accepted. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).resolves.toBeDefined();
  });

  it('BEFORE ITS WINDOW OPENS a run changes nothing', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(19);
    const c = change(0n, 191);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    sim.at(Number(OPENS) - 60);
    /* RED WHEN the step stops reading the window's opening: a change would apply while the signers may still cancel it. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).rejects.toThrow(
      /that run has not started yet/
    );
  });

  it('OUTSIDE ITS WINDOW a run changes nothing', async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    const leaves = oneChange(15);
    const c = change(0n, 151);
    const run = await approvedChanges(sim, PAYROLL, leaves, c);
    sim.at(NOW + 7_200);
    /* RED WHEN the step stops reading the window's close. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(ask(run, leaves, PAYROLL, c, 0))).rejects.toThrow(
      /the window for this run has closed/
    );
  });
});

describe('a company-wide change: each vault its own leaf, never a stricter vault', () => {
  const companyChange = async (sim: AccountSimulator, boundTo: Uint8Array, seed: number) => {
    const inner = bytes(seed);
    const leaves: PayoutLeafInput[] = [
      {
        details: toHex(pureCircuits.companyWideDetailsOf(inner, boundTo)),
        nonce: toHex(bytes(seed + 100))
      }
    ];
    const c = change(0n, seed);
    const run = await approvedChanges(sim, pureCircuits.companyWide(), leaves, c);
    return { args: { ...ask(run, leaves, pureCircuits.companyWide(), c, 0, boundTo), details: inner }, c };
  };

  it("changes a vault with no bar of its own, on the company's approvals, on its own leaf only", async () => {
    const sim = await live();
    await sim.adoptVault(PAYROLL, [A, B]);
    await sim.adoptVault(TREASURY, [A, B], 393);
    const { args, c } = await companyChange(sim, PAYROLL, 16);
    /* RED WHEN the account stops binding a company-wide leaf to the vault it changes. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange({ ...args, payingVault: TREASURY })).rejects.toThrow(
      /that change is not in the approved run/
    );
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(args)).resolves.toBeDefined();
    /* RED WHEN a company-wide change is marked in the record of payments rather than the record of changes. */
    expect(sim.ledger.movements.size()).toBe(0n);
    expect(sim.ledger.vaultChanges.size()).toBe(1n);
  });

  it("THE STRICTER-VAULT REFUSAL: a vault whose own bar is above the company's gets its own run", async () => {
    const sim = await live([A, B, C], 2n);
    await sim.adoptVault(TREASURY, [A, B]);
    await setBar(sim, TREASURY, 3n, 94);
    const { args, c } = await companyChange(sim, TREASURY, 17);
    /* RED WHEN the step stops comparing the vault's own bar with the company's. */
    await expect(sim.as(sim.applying(A, c)).approveVaultChange(args)).rejects.toThrow(/raise this on a run of its own/);
  });
});
