/** The two signers, the clock, the places of a batch and the approved run every batch test of the vault and the account shares. */
import { fromHex, type Hex, toHex } from 'vaults-core/core/crypto.js';
import { sumTreeOfLeaves } from 'vaults-core/midnight/payout-tree.js';

import { pureCircuits as P } from '../managed/contract/index.js';
import { pureCircuits as V } from '../managed-vault/contract/index.js';
import { type AccountSimulator, type Change, change, privateStateFor } from './simulator.js';

export const A = privateStateFor(1);
export const B = privateStateFor(2);

export const NOW = 1_800_000_000;
export const OPENS = BigInt(NOW - 3_600);
export const CLOSES = BigInt(NOW + 3_600);

export const bytes = (n: number) => new Uint8Array(32).fill(n);
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
export const ZERO = new Uint8Array(32);
export const TOKEN = bytes(0x9b);

/** One place of a batch as a vault pays it. */
export interface Pay {
  live: boolean;
  recipient: Uint8Array;
  amount: bigint;
  blinding: Uint8Array;
  nonce: Uint8Array;
}
export const pay = (to: number, amount: bigint, nonce: number): Pay => ({
  live: true,
  recipient: bytes(to),
  amount,
  blinding: bytes(0x40 + to),
  nonce: bytes(nonce)
});
export const UNUSED: Pay = { live: false, recipient: ZERO, amount: 0n, blinding: ZERO, nonce: ZERO };
export const fill4 = (ps: Pay[]): Pay[] => [...ps, ...Array.from({ length: 4 - ps.length }, () => UNUSED)];

/** A run over these leaves and amounts naming `runVault`, raised by A and approved by B: what a step hands the account,
 * and each leaf's path. */
export async function approvedRunOn(
  sim: AccountSimulator,
  leaves: { leaf: Uint8Array; amount: bigint }[],
  seed: number,
  runVault: Uint8Array
) {
  const tree = sumTreeOfLeaves(
    leaves.map((l) => toHex(l.leaf) as Hex),
    leaves.map((l) => l.amount),
    toHex(TOKEN) as Hex
  );
  const c: Change = change(0n, seed);
  const payees = BigInt(leaves.length);
  await sim
    .as(sim.applying(A, c))
    .proposeRun({ root: fromHex(tree.root), payees, from: OPENS, until: CLOSES, vault: runVault });
  const id = sim.proposalId(P.runPayload(fromHex(tree.root), payees, OPENS, CLOSES, 0n), c.salt, runVault);
  for (const s of [B]) await sim.as(sim.applying(s, c)).approve(id);
  const base = {
    proposal: id,
    runVault,
    root: fromHex(tree.root),
    payees,
    opensAt: OPENS,
    closesAt: CLOSES,
    required: 0n,
    salt: c.salt
  };
  return { id, base, pathFor: tree.pathFor };
}

/** A payee's leaf, as the run builder makes it, for a run of this vault or a company-wide one. */
export const payeeLeaf = (w: { self: Uint8Array }, p: Pay, companyWide = false): Uint8Array => {
  const details = V.payoutDetails(p.recipient, TOKEN, p.amount, p.blinding);
  return P.payoutLeaf(companyWide ? P.companyWideDetailsOf(details, w.self) : details, p.nonce);
};
/** A batch's leaf over four places, as the run builder makes it: a payee's leaf per live place, zero and nothing for an unused one. */
export const batchLeaf = (
  w: { self: Uint8Array },
  ps: Pay[],
  companyWide = false
): { leaf: Uint8Array; amount: bigint } => {
  const places = fill4(ps);
  const leaves = places.map((p) => (p.live ? payeeLeaf(w, p, companyWide) : ZERO));
  const amounts = places.map((p) => (p.live ? p.amount : 0n));
  return { leaf: P.batchLeafOf(leaves, amounts), amount: amounts.reduce((t, a) => t + a, 0n) };
};

export const paidMarks = (w: { sim: AccountSimulator }, leaf: Uint8Array, nonce: Uint8Array) => [
  w.sim.ledger.movements.member(P.paidMovementOf(leaf)),
  w.sim.ledger.movements.member(P.paidOnceOf(nonce))
];

/** `batchLeafOf([1…, 2…, 0, 0], [5, 7, 0, 0])`, worked out once by the contract. */
export const BATCH_LEAF_PIN = '597ad2ccaa579ca30a6fd26aff90679b351fd823efe925ee1d66069e1dbd766b';
