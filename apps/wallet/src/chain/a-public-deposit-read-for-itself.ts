/** A public deposit, read for itself: what it asks for and owes before this wallet pays, and what paying it added. */
import { bare } from 'vaults-core/midnight/account-deploy.js';
import { PUBLIC_DEPOSIT_ENTRY, readPublicDepositCall } from 'vaults-core/midnight/public-deposit-call.js';

import { BalanceRefused } from './balance-refused.js';
import { carriedBy } from './carried.js';
import type { TakenByTheDeposit, UnboundTransactionLike } from './deposit-paid-here.js';
import { fieldOf } from './fields-read-off-unknown-values.js';

export const carriesDustActions = (tx: Pick<UnboundTransactionLike, 'intents'>): boolean => {
  for (const intent of tx.intents?.values() ?? []) {
    const d = intent.dustActions;
    if (
      d !== undefined &&
      d !== null &&
      ((d.spends?.length ?? 0) > 0 ||
        (d.registrations?.length ?? 0) > 0 ||
        !Array.isArray(d.spends) ||
        !Array.isArray(d.registrations))
    )
      return true;
  }
  return false;
};

const entryPointName = (e: unknown): string => (e instanceof Uint8Array ? new TextDecoder().decode(e) : String(e));

export const everyCallIsThePublicDeposit = (tx: UnboundTransactionLike): boolean => {
  const actions = [...(tx.intents?.values() ?? [])].flatMap((i) => [...(i.actions ?? [])]);
  return actions.length > 0 && actions.every((a) => entryPointName(fieldOf(a, 'entryPoint')) === PUBLIC_DEPOSIT_ENTRY);
};

const refused = (why: string): BalanceRefused => new BalanceRefused(`${why}. Nothing has been paid.`);

/** The other money a deposit of each kind never takes, as the refusal says it. */
const NEVER_OWED = {
  shielded: 'this private deposit needs public money from this wallet',
  unshielded: 'this public deposit needs private money from this wallet as well'
} as const;

/** What a deposit owes, by token, beside its DUST fee; refuses money of any kind but `kind`. */
export function owedIn(tx: UnboundTransactionLike, kind: keyof typeof NEVER_OWED): Map<string, bigint> {
  const owed = new Map<string, bigint>();
  for (const segment of [0, ...(tx.intents?.keys() ?? [])]) {
    for (const [t, imbalance] of tx.imbalances(segment)) {
      if (imbalance >= 0n || t.tag === 'dust') continue;
      if (t.tag !== kind) throw refused(NEVER_OWED[kind]);
      const k = bare(String(t.raw));
      owed.set(k, (owed.get(k) ?? 0n) - imbalance);
    }
  }
  return owed;
}

/**
 * Reads a public deposit for itself: one call asking, in its declared effects, for one public token and one amount
 * and nothing else, and owing exactly that and nothing private.
 */
export function readThePublicDeposit(tx: UnboundTransactionLike, vault: string): TakenByTheDeposit {
  /* Signing the public coins also authorises any DUST already in it; the network fee is added after this wallet is done. */
  if (carriesDustActions(tx))
    throw refused('this deposit also spends or registers DUST, and one built here does neither');
  const actions = [...(tx.intents?.values() ?? [])].flatMap((i) => [...(i.actions ?? [])]);
  if (actions.length !== 1)
    throw refused("this deposit calls the vault's public deposit more than once, and a deposit is one call");
  const asks = readPublicDepositCall(actions[0], vault);
  if ('refused' in asks)
    throw refused(`this deposit does not ask for one public token and one amount of it (${asks.refused})`);
  const owed = owedIn(tx, 'unshielded');
  if (owed.size !== 1 || owed.get(asks.colour) !== asks.amount)
    throw refused('this deposit owes something other than what it puts into the vault');
  return { kind: 'public', token: asks.colour, amount: asks.amount };
}

/** A value as a transaction whose parts are read where they are there, or null where it is not an object. */
const asTransaction = (value: unknown): Partial<UnboundTransactionLike> | null =>
  typeof value === 'object' && value !== null ? value : null;

/**
 * Why what a public deposit's balancing added is not what was approved, or null when it is: it spends exactly the
 * approved amount of the approved token, net of change, from one coin, and every public coin made comes back to `own`.
 */
export function whyThePublicBalancingIsNotWhatWasApproved(
  recipe: unknown,
  approved: TakenByTheDeposit,
  own: string
): string | null {
  const base = asTransaction(carriedBy(fieldOf(recipe, 'baseTransaction')));
  if (base === null) return 'this wallet could not read what it was about to add';
  const balancing = fieldOf(recipe, 'balancingTransaction');
  if (balancing !== undefined && balancing !== null) {
    return 'this wallet was about to add more to it than this deposit';
  }
  if (
    carriesDustActions(base) ||
    (base.guaranteedOffer ?? null) !== null ||
    (base.fallibleOffer !== undefined && base.fallibleOffer !== null && base.fallibleOffer.size > 0)
  ) {
    return 'this wallet was about to add more to it than this deposit';
  }
  const net = new Map<string, bigint>();
  let spent = 0;
  for (const intent of base.intents?.values() ?? []) {
    for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
      if (offer === undefined || offer === null) continue;
      for (const input of offer.inputs ?? []) {
        const value = fieldOf(input, 'value');
        if (typeof value !== 'bigint') return 'this wallet could not read what it was about to add';
        const type = bare(String(fieldOf(input, 'type')));
        spent += 1;
        net.set(type, (net.get(type) ?? 0n) + value);
      }
      for (const output of offer.outputs ?? []) {
        const value = fieldOf(output, 'value');
        if (typeof value !== 'bigint') return 'this wallet could not read what it was about to add';
        if (bare(String(fieldOf(output, 'owner'))) !== bare(own))
          return 'this wallet was about to pay public money to someone other than itself';
        const type = bare(String(fieldOf(output, 'type')));
        net.set(type, (net.get(type) ?? 0n) - value);
      }
    }
  }
  for (const [token, value] of net) {
    if (value === 0n) continue;
    if (token !== bare(approved.token) || value !== approved.amount) {
      return 'this wallet was about to spend a different public amount from the one you approved';
    }
  }
  if (net.get(bare(approved.token)) !== approved.amount) {
    return 'this wallet was about to spend a different public amount from the one you approved';
  }
  /* The deposit is laid out for one public coin, and the chain refuses one that spends two. */
  return spent > 1 ? 'more-than-one-coin' : null;
}
