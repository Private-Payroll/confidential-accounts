/**
 * Looks for money in every account of a wallet, both kinds, one account after another. It belongs to no screen: leaving
 * one does not stop it, a lock does, and after the next unlock it goes on where it was.
 */
import type { Identity, Secret } from 'midnight-identity';
import { walletIdOf } from 'midnight-identity/store';

import { WALLET_ACCOUNTS } from '../accounts/subwallets.js';
import type { BalanceEngine, BalanceState, Side, StopBalance } from '../chain/balance-state.js';
import { GIVE_UP_AFTER_MS } from '../chain/balance-state.js';
import { holdsAnyOther } from '../chain/shielded-tokens.js';

/** What is known of an account's money. Zero and unknown are different facts: only `known` carries numbers. */
export type WalletBalanceRow =
  | { readonly kind: 'unknown' }
  | { readonly kind: 'checking' }
  | {
      readonly kind: 'known';
      /** Null for a side that nobody has read. */
      readonly shielded: Side | null;
      readonly unshielded: Side | null;
      /** Whether both sides were read to their end; if not, there may be money in it that no figure here names. */
      readonly isWhole: boolean;
    }
  | { readonly kind: 'failed' };
export type WalletBalanceRows = Readonly<Record<number, WalletBalanceRow>>;

/** What reads the two kinds of money. */
export interface MoneyEngines {
  readonly shielded: BalanceEngine;
  readonly unshielded: BalanceEngine;
}

const sidesOf = (row: WalletBalanceRow): readonly Side[] =>
  row.kind === 'known' ? [row.shielded, row.unshielded].filter((side) => side !== null) : [];

/** Whether an account is known to hold more than nothing, of any token on either side. */
export const holdsMoney = (row: WalletBalanceRow): boolean =>
  sidesOf(row).some(({ night, others }) => night > 0n || holdsAnyOther(others));

/** An open wallet: whose accounts are read, and the root that says which wallet it is. */
export interface OpenedWallet {
  readonly identity: Identity;
  readonly secret: Secret;
}
/** @throws Error for the keys of another wallet, whose accounts would be told as this one's. */
function refuseAnother(walletId: string, { secret }: OpenedWallet): void {
  if (walletIdOf(secret) !== walletId) throw new Error('The accounts of another wallet were not read for this one.');
}

export const sideOf = ({ night, others, asOf }: Extract<BalanceState, { name: 'synced' }>): Side => ({
  night,
  others,
  asOf
});

/** How far the looking has come for one wallet. */
export interface Looked {
  readonly rows: WalletBalanceRows;
  /** The accounts still to be looked at, the one being looked at first. */
  readonly left: readonly number[];
  readonly isLooking: boolean;
}

const NOT_YET: Looked = { rows: {}, left: [], isLooking: false };
const looked = new Map<string, Looked>();
/** Ends what is being read for a wallet now. */
const ends = new Map<string, () => void>();
const listeners = new Set<() => void>();

export const lookedAt = (walletId: string): Looked => looked.get(walletId) ?? NOT_YET;
export const whenLooked = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function say(walletId: string, now: Partial<Looked>): void {
  looked.set(walletId, { ...lookedAt(walletId), ...now });
  for (const listener of [...listeners]) listener();
}
const sayRow = (walletId: string, account: number, row: WalletBalanceRow): void => {
  say(walletId, { rows: { ...lookedAt(walletId).rows, [account]: row } });
};

interface SideRead {
  readonly side: Side | null;
  /** Whether it was read now, rather than told as it was saved before. */
  readonly isNow: boolean;
}

/** Reads one side to its end. It gives up when nothing has moved for a while, never for being long. */
function readSide(
  engine: BalanceEngine,
  identity: Identity,
  account: number,
  began: { stop: StopBalance }
): Promise<SideRead> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let saved: Side | null = null;
    let furthest = -1n;
    let isOver = false;
    let letGo: StopBalance | null = null;
    let clock: ReturnType<typeof setTimeout> | undefined;
    const finish = (read: SideRead): void => {
      if (isOver) return;
      isOver = true;
      clearTimeout(clock);
      letGo?.();
      resolve(read);
    };
    const waitsOn = (): void => {
      clearTimeout(clock);
      clock = setTimeout(() => finish({ side: saved, isNow: false }), GIVE_UP_AFTER_MS);
    };
    began.stop = () => finish({ side: saved, isNow: false });
    waitsOn();
    letGo = engine(identity, account, (state) => {
      if (isOver) return;
      if (state.name === 'failed') finish({ side: saved, isNow: false });
      else if (state.name === 'syncing' && state.applied > furthest) {
        furthest = state.applied;
        waitsOn();
      } else if (state.name === 'synced') {
        // An engine first tells what was saved, which is no answer to what it holds now.
        if (state.asOf >= startedAt) finish({ side: sideOf(state), isNow: true });
        else saved = sideOf(state);
      }
    });
    // It answered before its handle was returned.
    if (isOver) letGo();
  });
}

const rowOf = (shielded: SideRead, unshielded: SideRead): WalletBalanceRow =>
  shielded.side === null && unshielded.side === null
    ? { kind: 'failed' }
    : {
        kind: 'known',
        shielded: shielded.side,
        unshielded: unshielded.side,
        isWhole: shielded.isNow && unshielded.isNow
      };

async function goThrough(walletId: string, identity: Identity, engines: MoneyEngines): Promise<void> {
  let isStopped = false;
  const sides = [{ stop: (): void => undefined }, { stop: (): void => undefined }] as const;
  ends.set(walletId, () => {
    isStopped = true;
    for (const side of sides) side.stop();
  });
  say(walletId, { isLooking: true });
  for (let [account] = lookedAt(walletId).left; account !== undefined; [account] = lookedAt(walletId).left) {
    const before = lookedAt(walletId).rows[account] ?? { kind: 'unknown' };
    sayRow(walletId, account, { kind: 'checking' });
    const [shielded, unshielded] = await Promise.all([
      readSide(engines.shielded, identity, account, sides[0]),
      readSide(engines.unshielded, identity, account, sides[1])
    ]);
    // Read from a flag of this walk's own: another may have begun since it was stopped, and its rows must not be
    // written over.
    if (isStopped) return;
    const row = rowOf(shielded, unshielded);
    sayRow(walletId, account, row.kind === 'failed' && before.kind === 'known' ? { ...before, isWhole: false } : row);
    say(walletId, { left: lookedAt(walletId).left.filter((each) => each !== account) });
  }
  ends.delete(walletId);
  say(walletId, { isLooking: false });
}

/** Goes on with the accounts that are left, unless it is under way. */
export function goOnLooking(walletId: string, open: OpenedWallet, engines: MoneyEngines): void {
  refuseAnother(walletId, open);
  const { left, isLooking } = lookedAt(walletId);
  if (isLooking || left.length === 0) return;
  void goThrough(walletId, open.identity, engines);
}

/** Looks at these accounts, after any that are left already. */
export function lookFor(
  walletId: string,
  open: OpenedWallet,
  engines: MoneyEngines,
  accounts: readonly number[] = WALLET_ACCOUNTS
): void {
  refuseAnother(walletId, open);
  const { left } = lookedAt(walletId);
  say(walletId, { left: [...left, ...accounts.filter((account) => !left.includes(account))] });
  goOnLooking(walletId, open, engines);
}

/** Stops where it is, as when the wallet locks. What was found stays, and so does what is left. */
export function restFromLooking(walletId: string): void {
  const end = ends.get(walletId);
  if (end === undefined) return;
  ends.delete(walletId);
  end();
  const { rows, left } = lookedAt(walletId);
  const [now] = left;
  say(walletId, {
    isLooking: false,
    rows: now === undefined ? rows : { ...rows, [now]: { kind: 'unknown' } }
  });
}
