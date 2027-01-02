/**
 * One approved leg's payments, as a signer's device hands them to the code that builds them, every value a string. They
 * carry no key, but a payment's blinding, nonce and path are all a vault needs to send it to its approved payee.
 */
import { symbolOf } from '../core/assets.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { type PaymentFacts, PAYOUT_TREE_DEPTH, type PayrollRun, type SumStep } from './payout-tree.js';
import type { RunWindow } from './run-status.js';

/** One person's payment in an approved leg. */
export interface PrivatePaymentOnTheWire {
  /** Their position in the leg, as the tree was built. */
  readonly index: number;
  /** How they are paid, which is the kind of their address: `shielded` through the vault's private payout,
   * `unshielded` through its public one. Read off the payment the leg was raised with, never chosen. */
  readonly kind: 'shielded' | 'unshielded';
  /** Their address, as they registered it, private or public as `kind` says. */
  readonly payee: string;
  readonly token: Hex;
  /** In the asset's smallest unit, as decimal digits. */
  readonly amount: string;
  readonly blinding: Hex;
  readonly nonce: Hex;
  readonly leaf: Hex;
  /** Their path in the run's sum tree: per level, the sibling node, its sum and the side. */
  readonly path: readonly Hex[];
  /** Whether the account already records them paid; `null` when this deployment cannot say. */
  readonly paid: boolean | null;
}

/** What a vault is handed for one approved leg, and every person in it. */
export interface PrivatePaymentOrderOnTheWire {
  /** The token the leg pays: what its root commits to and every payment on it moves. */
  readonly asset: string;
  /** The form the leg pays in. One leg pays one token in one form. */
  readonly form: 'shielded' | 'unshielded';
  /** What a screen shows for the token. Never the token itself. */
  readonly symbol: string;
  readonly vault: Hex;
  /** The proposal's identity, as the chain opened it. */
  readonly proposal: Hex;
  readonly salt: Hex;
  readonly root: Hex;
  readonly payees: string;
  /** Seconds since the Unix epoch, as decimal digits. */
  readonly opensAt: string;
  readonly closesAt: string;
  /**
   * The approvals the proposal needed when it was raised, as decimal digits; its identity is worked out from them
   * again. Absent when it needed no more than its vault's own bar.
   */
  readonly required?: string;
  readonly payments: readonly PrivatePaymentOnTheWire[];
}

/** The widths, in bytes, of one level's three values: the sibling node, its sum, and the side. */
const WIDTHS = [32, 16, 1] as const;

/** A non-negative integer as `width` little-endian bytes. */
const intToHex = (n: bigint, width: number): Hex => {
  const out = new Uint8Array(width);
  let v = n;
  for (let i = 0; i < width; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n || n < 0n) throw new Error(`a value on a payment's path does not fit ${width} bytes`);
  return toHex(out);
};

/** Little-endian bytes back to an integer. */
const intOf = (bytes: Uint8Array): bigint => bytes.reduceRight((acc, b) => (acc << 8n) | BigInt(b), 0n);

/** A payee's path, as the payout tree hands it out, onto the wire. */
export const pathToWire = (path: readonly SumStep[]): Hex[] =>
  path.flatMap((step) => [
    intToHex(step.sibling, WIDTHS[0]),
    intToHex(step.siblingSum, WIDTHS[1]),
    step.goesLeft ? '01' : '00'
  ]);

/** What every refusal of a damaged path says, with the reason in the middle. */
const damaged = (reason: string): Error =>
  new Error(
    `the payment details this device received are damaged (${reason}), so nothing was sent. ` +
      "Open the run's payments again; if this repeats, the service is sending a bad record."
  );

/** A payee's path back off the wire, in the shape the account's circuit takes. Refuses anything but that shape. */
export const pathFromWire = (hex: readonly string[]): SumStep[] => {
  if (!Array.isArray(hex) || hex.some((h) => typeof h !== 'string' || !/^(?:[0-9a-f]{2})*$/u.test(h))) {
    throw damaged('the path is not a list of byte strings');
  }
  const expected = PAYOUT_TREE_DEPTH * WIDTHS.length;
  if (hex.length !== expected) {
    throw damaged(`the path has ${hex.length} values where a path has ${expected}`);
  }
  const path: SumStep[] = [];
  for (let level = 0; level < PAYOUT_TREE_DEPTH; level++) {
    const at = (k: 0 | 1 | 2): Uint8Array => {
      const bytes = fromHex(hex[level * WIDTHS.length + k]!);
      if (bytes.length !== WIDTHS[k]) {
        throw damaged(`level ${level} of the path has a value of the wrong width`);
      }
      return bytes;
    };
    const [node, sum, side] = [at(0), at(1), at(2)];
    if (side[0] !== 0 && side[0] !== 1) {
      throw damaged(`level ${level} of the path names no side`);
    }
    path.push({ sibling: intOf(node), siblingSum: intOf(sum), goesLeft: side[0] === 1 });
  }
  return path;
};

/**
 * One leg's payments. They are given only when `built` has the leaves and root recorded when the leg was raised, and
 * those make the identity the chain opened the proposal under; any other payments would pay people nobody approved.
 */
export function assemblePrivatePayments(input: {
  readonly order: {
    readonly asset: string;
    readonly form: 'shielded' | 'unshielded';
    readonly vault: Hex;
    readonly proposal: Hex;
    readonly salt: Hex;
    readonly root: Hex;
    readonly payees: bigint;
    readonly opensAt: bigint;
    readonly closesAt: bigint;
  };
  /** The leaves recorded when the leg was raised, in tree order. A retry is raised over the same tree. */
  readonly leaves: readonly Hex[];
  readonly window: RunWindow;
  /** The contract's own identity of a round over these leaves in this window. */
  readonly idFrom: (leaves: Hex[], window: RunWindow) => Hex;
  readonly built: Pick<PayrollRun, 'tree' | 'payeeArgs'>;
  readonly facts: readonly PaymentFacts[];
  /** The leaves the account records paid, or `null` when this deployment cannot say. */
  readonly paid: ReadonlySet<string> | null;
  /** For a retry, each payment's position in the leg it retries, in the order the retry named them. Absent for a leg's
   * own round, which pays every leaf. */
  readonly indices?: readonly number[];
}): { readonly order: PrivatePaymentOrderOnTheWire } | { readonly refusal: string } {
  const { order, built } = input;
  const leaves = built.tree.leaves;
  const same =
    leaves.length === input.leaves.length &&
    leaves.every((leaf, i) => leaf === input.leaves[i]) &&
    built.tree.root === order.root &&
    built.tree.payees === order.payees &&
    input.facts.length === (input.indices?.length ?? leaves.length) &&
    input.idFrom([...leaves], input.window) === order.proposal;
  const positions = input.indices;
  if (!same || (positions !== undefined && positions.length !== input.facts.length)) {
    return {
      refusal:
        'the payments this run would make now are not the ones its signers approved, so nothing is ' + 'offered to pay.'
    };
  }
  /*
   * Each payment goes out in the form of its payee's address. Its leaf was built from that kind of address, and the
   * device refuses an address of another kind.
   */
  /*
   * Every payment must be in the leg's token and form. The proposal's root commits to no other, so if one differs
   * nothing is offered to pay.
   */
  const mixed = input.facts.some(
    (fact, i) => fact.payee.kind !== order.form || built.payeeArgs(i).token.toLowerCase() !== order.asset
  );
  if (mixed) {
    return {
      refusal:
        `a payment on this leg is not ${symbolOf(order.asset)} paid ` +
        `${order.form === 'shielded' ? 'privately' : 'publicly'}, and one leg pays one token in one form, ` +
        'so nothing is offered to pay.'
    };
  }
  const payments = input.facts.map((fact, i): PrivatePaymentOnTheWire => {
    const args = built.payeeArgs(i);
    return {
      index: positions === undefined ? i : positions[i]!,
      kind: fact.payee.kind,
      payee: fact.payee.bech32,
      token: args.token,
      amount: args.amount.toString(),
      blinding: args.blinding,
      nonce: args.nonce,
      leaf: args.leaf,
      path: pathToWire(args.path),
      paid: input.paid === null ? null : input.paid.has(args.leaf)
    };
  });
  return {
    order: {
      asset: order.asset,
      form: order.form,
      symbol: symbolOf(order.asset),
      vault: order.vault,
      proposal: order.proposal,
      salt: order.salt,
      root: order.root,
      payees: order.payees.toString(),
      opensAt: order.opensAt.toString(),
      closesAt: order.closesAt.toString(),
      payments
    }
  };
}
