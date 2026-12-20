/* Builds a payroll run's sum tree with the contract's own node circuits, so its root is the one the account walks. */
import { pureCircuits } from '../../contracts/managed/contract/index.js';
import { type AssetId, assetIdHex, type LedgerForm, NO_ASSET, symbolOf } from '../core/assets.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { type Payee, type PayeeAddress, type PayeeKind, recipientOf } from './payee-address.js';
import {
  type PayeeSecrets,
  payeeSecretsAt,
  type PayRecord,
  type PayRecords,
  type RunIdentity,
  runSecrets
} from './run-keys.js';

/** The depth the contract is compiled for. Changing one without the other is a payroll that cannot settle. */
export const PAYOUT_TREE_DEPTH = 16;

/** The largest amount a sum in the tree may reach: the contract casts every sum to 128 bits. */
const MAX_SUM = (1n << 128n) - 1n;

/** The element at `i`, or a refusal naming what was missing. Every index here was checked before it is read. */
const at = <T>(xs: readonly T[], i: number, what: string): T => {
  const x = xs[i];
  if (x === undefined) throw new Error(`there is no ${what} at position ${i}`);
  return x;
};

/** One payment, as the run commits to it. */
export interface PayoutLeafInput {
  /** The payment's details (who, which token, how much) blinded and hashed by the vault's own circuit; the account sees 32 opaque bytes. */
  details: Hex;
  /**
   * The payee's secret nonce, derived from the run's pay key: the same for one person, month, kind and occurrence however
   * often a run is drawn, and the account refuses a second payment carrying it.
   */
  nonce: Hex;
}

/** One level of a payee's path, in the shape the contract's `SumStep` takes. */
export interface SumStep {
  sibling: bigint;
  siblingSum: bigint;
  goesLeft: boolean;
}

export interface PayoutTree {
  /** What the signers approve: it commits the tree, the total and the asset. */
  root: Hex;
  /** How many payees. Bound into the proposal's payload beside the root. */
  payees: bigint;
  /** Leaf hashes, in tree order. */
  leaves: Hex[];
  /** What each leaf pays, in tree order. */
  amounts: bigint[];
  /** The token the run pays in: what its root commits to, and what the vault hands the account when it pays. */
  asset: Hex;
  /** The sum of `amounts`: what the root binds the run to pay at most. */
  total: bigint;
  /** The top node, which the root hashes beside the total and the token. */
  top: bigint;
  /** One payee's path, from their leaf node up to the top. */
  pathFor(index: number): SumStep[];
  /** Where a payee sits, by leaf. */
  indexOf(leaf: Hex): number;
}

/** One payee's leaf, from the contract's own circuit, as the account recomputes it when a payment is recorded. */
export const payoutLeafOf = (p: PayoutLeafInput): Hex =>
  toHex(pureCircuits.payoutLeaf(fromHex(p.details), fromHex(p.nonce)));

/** The value the account records for the person and month a nonce stands for: the contract's own `paidOnceOf`. */
export const paidOnceOfNonce = (nonce: Hex): Hex => toHex(pureCircuits.paidOnceOf(fromHex(nonce)));

/** The value the account records when this leaf is paid (the contract's own `paidMovementOf`), which a payee tests privately. */
export const paidMovementOfLeaf = (leaf: Hex): Hex => toHex(pureCircuits.paidMovementOf(fromHex(leaf)));

/** A node of the sum tree and the sum of the amounts under it. */
interface SumNode {
  node: bigint;
  sum: bigint;
}

/** The node standing for a subtree with no payees in it. */
const EMPTY: SumNode = { node: 0n, sum: 0n };

/** Every level of a sum tree over these leaves and amounts, leaves first; a node with no payee under it is `EMPTY`. */
const levelsOf = (leaves: Hex[], amounts: bigint[]): SumNode[][] => {
  if (leaves.length === 0) throw new Error('a payroll run needs at least one payee');
  if (leaves.length > 2 ** PAYOUT_TREE_DEPTH) {
    throw new Error(`a run holds at most ${2 ** PAYOUT_TREE_DEPTH} payees; this one has ${leaves.length}`);
  }
  if (amounts.length !== leaves.length) {
    throw new Error(
      `this run has ${leaves.length} payees and ${amounts.length} amounts; every payee is paid one amount`
    );
  }
  amounts.forEach((a, i) => {
    if (a < 0n) {
      throw new Error(`payee ${i + 1}'s amount is below zero, and a payment is never negative; correct the amount`);
    }
    if (a > MAX_SUM) {
      throw new Error(`payee ${i + 1}'s amount is larger than any payment can be; check the amount and its units`);
    }
  });
  const levels: SumNode[][] = [
    leaves.map((leaf, i) => ({
      node: pureCircuits.sumLeafNode(fromHex(leaf), at(amounts, i, 'amount')),
      sum: at(amounts, i, 'amount')
    }))
  ];
  for (let d = 0; d < PAYOUT_TREE_DEPTH; d++) {
    const below = at(levels, d, 'level');
    const above: SumNode[] = [];
    for (let j = 0; j < below.length; j += 2) {
      const left = at(below, j, 'node');
      const right = below[j + 1] ?? EMPTY;
      const sum = left.sum + right.sum;
      /* Refused here as the contract refuses it: a sum past 128 bits cannot be cast back. */
      if (sum > MAX_SUM)
        throw new Error("this run's total is larger than any run can carry; check the amounts and their units");
      above.push({ node: pureCircuits.sumInnerNode(left.node, left.sum, right.node, right.sum), sum });
    }
    levels.push(above);
  }
  return levels;
};

/** The sum tree over these leaves at these amounts in one asset; it refuses nothing about the leaves (`buildPayoutTree` does). */
export const sumTreeOfLeaves = (
  leaves: Hex[],
  amounts: bigint[],
  asset: Hex
): Pick<PayoutTree, 'root' | 'total' | 'top' | 'pathFor'> => {
  const levels = levelsOf(leaves, amounts);
  const top = at(at(levels, PAYOUT_TREE_DEPTH, 'level'), 0, 'top');
  return {
    root: toHex(pureCircuits.sumRootOf(top.node, top.sum, fromHex(asset))),
    total: top.sum,
    top: top.node,
    pathFor: (index) => {
      at(leaves, index, 'payee');
      const path: SumStep[] = [];
      for (let d = 0; d < PAYOUT_TREE_DEPTH; d++) {
        const here = index >> d;
        const sibling = at(levels, d, 'level')[here ^ 1] ?? EMPTY;
        path.push({ sibling: sibling.node, siblingSum: sibling.sum, goesLeft: (here & 1) === 0 });
      }
      return path;
    }
  };
};

/** The root of a set of leaf values at their amounts in one token, for a view that holds only a run's leaves. */
export const rootOfLeaves = (leaves: Hex[], amounts: bigint[], asset: Hex): Hex =>
  sumTreeOfLeaves(leaves, amounts, asset).root;

/** The asset a run's root commits to: the token itself, the same 32 bytes in either form, as the vault hands it over. */
export const runAssetOf = (asset: AssetId): Hex => assetIdHex(asset) as Hex;

/** The word a person reads for a form of money. */
const formWord = (form: LedgerForm): string => (form === 'shielded' ? 'private' : 'public');

/** Refuses a run of more than one token or more than one form before anything is built: a run is approved as one kind of money. */
export const refuseAMixedRun = (facts: readonly Pick<PaymentFacts, 'payee' | 'token'>[], asset: AssetId): void => {
  if (asset === NO_ASSET) {
    throw new Error('a run has to name the token it pays in, and this one names no asset. Nothing was built.');
  }
  runAssetOf(asset);
  const forms = [...new Set(facts.map((f) => f.payee.kind))];
  if (forms.length > 1) {
    const first = facts.findIndex((f) => f.payee.kind !== facts[0]!.payee.kind);
    throw new Error(
      `This run has both private and public payments (payment 1 is ${formWord(facts[0]!.payee.kind)}, ` +
        `payment ${first + 1} is ${formWord(facts[first]!.payee.kind)}). A run pays one token, one way. ` +
        'Create one run for the private payments and one for the public payments. Each is approved on its own. ' +
        'Nothing was created.'
    );
  }
  const other = facts.findIndex((f) => f.token.toLowerCase() !== asset);
  if (other >= 0) {
    throw new Error(
      `Payment ${other + 1} is in ${symbolOf(facts[other]!.token.toLowerCase())} and this run pays ` +
        `${symbolOf(asset)}. A run pays one token. Create a separate run for ` +
        `${symbolOf(facts[other]!.token.toLowerCase())}. Nothing was created.`
    );
  }
};

/** The root of a run's leaves at the amounts its payments name, in the run's token; refuses a mixed set as `buildRun` does. */
export const rootOfPayments = (leaves: Hex[], facts: readonly PaymentFacts[], asset: AssetId): Hex => {
  refuseAMixedRun(facts, asset);
  return rootOfLeaves(
    leaves,
    facts.map((f) => f.amount),
    runAssetOf(asset)
  );
};

/** Builds the run's tree; a payee's index is where their leaf sits, so order is part of the run. */
export const buildPayoutTree = (payments: PayoutLeafInput[], amounts: bigint[], asset: Hex): PayoutTree => {
  if (payments.length === 0) {
    /* The chain refuses it too; this one gives a person a sentence. */
    throw new Error('a payroll run needs at least one payee');
  }
  if (payments.length > 2 ** PAYOUT_TREE_DEPTH) {
    throw new Error(`a run holds at most ${2 ** PAYOUT_TREE_DEPTH} payees; this one has ${payments.length}`);
  }

  const leaves = payments.map(payoutLeafOf);

  /* Two payees with one leaf are one payee the account would refuse to pay a second time, found late and silently. */
  const seen = new Map<string, number>();
  leaves.forEach((leaf, i) => {
    const first = seen.get(leaf);
    if (first !== undefined) {
      throw new Error(
        `payees ${first} and ${i} have the same leaf — a nonce has been reused, and the ` +
          `second of them could never be paid`
      );
    }
    seen.set(leaf, i);
  });

  /* Two payees with one nonce are one person paid twice for one month; the account would refuse the second on chain. */
  const nonces = new Map<string, number>();
  payments.forEach((p, i) => {
    const key = p.nonce.toLowerCase();
    const first = nonces.get(key);
    if (first !== undefined) {
      throw new Error(
        `payees ${first + 1} and ${i + 1} on this run are the same person, paid for the same month. ` +
          'Remove one of them. If both payments are meant, pay the second as a numbered extra'
      );
    }
    nonces.set(key, i);
  });

  const tree = sumTreeOfLeaves(leaves, amounts, asset);
  return {
    ...tree,
    payees: BigInt(payments.length),
    leaves,
    amounts: [...amounts],
    asset,
    indexOf: (leaf) => leaves.indexOf(leaf)
  };
};

/** One payment as a person would describe it: the payee's address (both of its keys from one decode), the token and the amount. */
export interface PaymentFacts {
  /** Whom it pays; the kind of money is read off this address, so no field can name another kind. */
  payee: Payee;
  token: Hex;
  amount: bigint;
}

/** A run's payments where every payee is private, said in the type. */
export type ShieldedPaymentFacts = PaymentFacts & { payee: PayeeAddress };

/** What a vault needs to make one payment, beside the proposal's own arguments. */
export interface PayeeArgs extends PaymentFacts {
  index: number;
  /** Where this payee sat in the run these facts came from. Differs from `index` in a retry. */
  originalIndex: number;
  blinding: Hex;
  nonce: Hex;
  details: Hex;
  leaf: Hex;
  path: SumStep[];
  /** The run's token, which its root commits to and every payment on it moves. */
  asset: Hex;
}

export interface PayrollRun {
  tree: PayoutTree;
  identity: RunIdentity;
  facts: PaymentFacts[];
  /** What each payee is paid for, in tree order: the person, the month, the kind and the occurrence. */
  records: PayRecord[];
  secrets: PayeeSecrets[];
  payments: PayoutLeafInput[];
  /** Everything needed to pay payee `i`, assembled once and not by the caller. */
  payeeArgs(index: number): PayeeArgs;
  /** Which payee of the ORIGINAL run each position came from. Identity, except in a retry. */
  originalIndices: number[];
}

/** The vault's own `payoutDetails` circuit, passed in: a second derivation here would build a tree the chain refuses. */
export type DetailsOf = (recipient: Uint8Array, token: Uint8Array, amount: bigint, blinding: Uint8Array) => Uint8Array;

/** Both of the vault's details circuits, indexed by the payee's own kind, so a leaf is never built under the other kind. */
export type DetailsOfKind = Readonly<Record<PayeeKind, DetailsOf>>;

/** What every tree this file builds carries, payroll's or a one-off's: the tree, its payments and how each is paid. */
export type PaidTree = Omit<PayrollRun, 'identity' | 'records'>;

const assembledTree = (
  tree: PayoutTree,
  facts: PaymentFacts[],
  secrets: PayeeSecrets[],
  payments: PayoutLeafInput[],
  originalIndices: number[]
): PaidTree => ({
  tree,
  facts,
  secrets,
  payments,
  originalIndices,
  payeeArgs: (index) => {
    if (!Number.isInteger(index) || index < 0 || index >= facts.length) {
      throw new Error(`this run has ${facts.length} payees; there is no payee ${index}`);
    }
    return {
      index,
      originalIndex: at(originalIndices, index, 'payee'),
      ...at(facts, index, 'payee'),
      blinding: at(secrets, index, 'payee').blinding,
      nonce: at(secrets, index, 'payee').nonce,
      details: at(payments, index, 'payee').details,
      /* The payee's position in this run's own tree: a retry pays over a tree of only the people it names. */
      leaf: at(tree.leaves, index, 'payee'),
      path: tree.pathFor(index),
      asset: tree.asset
    };
  }
});

const assemble = (
  tree: PayoutTree,
  identity: RunIdentity,
  facts: PaymentFacts[],
  records: PayRecord[],
  secrets: PayeeSecrets[],
  payments: PayoutLeafInput[],
  originalIndices: number[]
): PayrollRun => ({ ...assembledTree(tree, facts, secrets, payments, originalIndices), identity, records });

/* The derivation and the recipient bytes are both read off `f.payee`, so a payee is never committed under the other kind. */
const leafInputsOf = (
  facts: readonly PaymentFacts[],
  secrets: readonly PayeeSecrets[],
  detailsOf: DetailsOfKind
): PayoutLeafInput[] =>
  facts.map((f, i) => ({
    details: toHex(
      detailsOf[f.payee.kind](
        fromHex(recipientOf(f.payee)),
        fromHex(f.token),
        f.amount,
        fromHex(at(secrets, i, 'payee').blinding)
      )
    ),
    nonce: at(secrets, i, 'payee').nonce
  }));

/** Builds a run any signer rebuilds byte for byte from its identity, its pay key, what each payee is paid for and the payroll, in order. */
export const buildRun = (
  identity: RunIdentity,
  facts: PaymentFacts[],
  detailsOf: DetailsOfKind,
  /** The pay key of the run's epoch and what each payment is for, one record per payment in order. */
  pay: PayRecords,
  /** The token the run pays in. Every payment on it moves this token, in one form. */
  asset: AssetId
): PayrollRun => {
  refuseAMixedRun(facts, asset);
  if (pay.records.length !== facts.length) {
    throw new Error(
      `this run has ${facts.length} payments and says what ${pay.records.length} of them are for; ` +
        'every payment names the person, the month and the kind of pay it is'
    );
  }
  const secrets = runSecrets(identity, pay);
  const payments = leafInputsOf(facts, secrets, detailsOf);

  return assemble(
    buildPayoutTree(
      payments,
      facts.map((f) => f.amount),
      runAssetOf(asset)
    ),
    identity,
    facts,
    pay.records,
    secrets,
    payments,
    facts.map((_, i) => i)
  );
};

/** The pay key a retry is raised under when its leg was raised under an older one, and the vault's details circuits. */
export interface RetryPayKey {
  readonly payKeyEpoch: number;
  readonly key: Hex;
  readonly detailsOf: DetailsOfKind;
}

/**
 * The run that pays some of a leg's people again, over a tree of only them at their original positions. Under the leg's own
 * pay key it reuses their leaves, so the chain pays each once; under a newer key the approvals' every-epoch read must.
 */
export const buildRetryRun = (original: PayrollRun, indices: number[], newer?: RetryPayKey): PayrollRun => {
  if (indices.length === 0) throw new Error('nothing outstanding to retry');

  const seen = new Set<number>();
  for (const i of indices) {
    if (!Number.isInteger(i) || i < 0 || i >= original.payments.length) {
      throw new Error(`payee ${i} is not in the original run`);
    }
    if (seen.has(i)) throw new Error(`payee ${i} listed twice`);
    seen.add(i);
  }

  refuseAMixedRun(
    indices.map((i) => at(original.facts, i, 'payee')),
    original.tree.asset
  );
  const facts = indices.map((i) => at(original.facts, i, 'payee'));
  const records = indices.map((i) => at(original.records, i, 'payee'));
  if (newer === undefined || newer.payKeyEpoch === original.identity.payKeyEpoch) {
    const payments = indices.map((i) => at(original.payments, i, 'payee'));
    return assemble(
      buildPayoutTree(
        payments,
        facts.map((f) => f.amount),
        original.tree.asset
      ),
      original.identity,
      facts,
      records,
      indices.map((i) => at(original.secrets, i, 'payee')),
      payments,
      indices
    );
  }
  const identity = { ...original.identity, payKeyEpoch: newer.payKeyEpoch };
  const secrets = payeeSecretsAt(identity, { key: newer.key, records: original.records }, indices);
  const payments = leafInputsOf(facts, secrets, newer.detailsOf);
  return assemble(
    buildPayoutTree(
      payments,
      facts.map((f) => f.amount),
      original.tree.asset
    ),
    identity,
    facts,
    records,
    secrets,
    payments,
    indices
  );
};

/** A one-off payment's tree: one leaf, from the one-off's own secrets, checked by the account as any run. */
export const buildOneOffRun = (
  facts: PaymentFacts,
  secrets: PayeeSecrets,
  detailsOf: DetailsOfKind,
  asset: AssetId
): PaidTree => {
  refuseAMixedRun([facts], asset);
  const payments = leafInputsOf([facts], [secrets], detailsOf);
  return assembledTree(buildPayoutTree(payments, [facts.amount], runAssetOf(asset)), [facts], [secrets], payments, [0]);
};
