/** What a person calls a wallet and its accounts, and which account is open: labels, so a damaged row reads as no names. */
import { type FoundRow, WalletKinds, type WalletStore, type Worth } from 'midnight-identity/store';
import type { useText } from 'vaults-ui';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { isFields, isNamed } from './record-checks.js';
import { assertWalletAccount, isWalletAccount, MAIN_ACCOUNT } from './subwallets.js';

export interface WalletNames {
  /** The whole wallet's name, or null for one that has none. */
  readonly wallet: string | null;
  /** Account number, as a string, to the person's name for it. */
  readonly accounts: Readonly<Record<string, string>>;
  readonly lastUsed: number;
}

const row = { kind: WalletKinds.names };
const NO_NAMES: WalletNames = Object.freeze({ wallet: null, accounts: Object.freeze({}), lastUsed: MAIN_ACCOUNT });

/** The names as a row keeps them. */
export function namesGiven(value: unknown): WalletNames {
  if (!isFields(value)) return NO_NAMES;
  const { wallet, accounts, lastUsed } = value;
  const names = isFields(accounts) ? Object.entries(accounts) : [];
  return {
    wallet: isNamed(wallet) ? wallet : null,
    accounts: Object.fromEntries(names.filter((entry): entry is [string, string] => isNamed(entry[1]))),
    lastUsed: typeof lastUsed === 'number' && isWalletAccount(lastUsed) ? lastUsed : MAIN_ACCOUNT
  };
}

/** Names that came from elsewhere, as "This wallet and 3 accounts". */
export function namesWords(say: ReturnType<typeof useText>, value: unknown): string {
  const { wallet, accounts } = namesGiven(value);
  const count = Object.keys(accounts).length;
  if (count === 0) return say('saved.names-wallet');
  return say(wallet === null ? 'saved.names-accounts' : 'saved.names-both', { count });
}

/** The names in the rows of a wallet, as `drawn` or a change hands them over. */
export const namesIn = (rows: readonly FoundRow[] | null | undefined): WalletNames =>
  rows?.[0]?.whole === true ? namesGiven(rows[0].value) : NO_NAMES;

/** The names kept for a wallet, open or locked. */
export const namesOf = (walletId: string): WalletNames => namesIn(walletStore().of(walletId).drawn(row.kind));
export const walletNameOf = (walletId: string): string | null => namesOf(walletId).wallet;
export const accountNamesOf = (walletId: string): WalletNames['accounts'] => namesOf(walletId).accounts;

/** The row a wallet's name lands with, so that every tab shows it from the first moment. */
export const namedAs = (name: string | undefined) => {
  const wallet = name?.trim() ?? '';
  return wallet === '' ? [] : [{ ...row, value: { ...NO_NAMES, wallet } }];
};

/** Changes the names as they are in the store. @throws StorageError with nothing changed. */
const changed = (walletId: string, change: (now: WalletNames) => WalletNames, worth?: Worth): Promise<void> =>
  walletStore()
    .of(walletId)
    .change([row], ([found]) => ({ put: [{ ...row, value: change(namesIn(found)) }], answer: undefined }), worth);

/** Names a wallet; an empty name takes its name away. */
export const nameWallet = (walletId: string, name: string): Promise<void> =>
  changed(walletId, (now) => ({ ...now, wallet: name.trim() === '' ? null : name.trim() }));

/** Names one account; an empty name takes it off, and the account is called by its own name again. */
export async function nameAccount(walletId: string, account: number, name: string): Promise<void> {
  assertWalletAccount(account);
  await changed(walletId, (now) => {
    const { [String(account)]: _before, ...others } = now.accounts;
    return { ...now, accounts: name.trim() === '' ? others : { ...others, [account]: name.trim() } };
  });
}

/** The account this window has open in each wallet: another window may have another, and neither turns the other. */
const open = new WeakMap<WalletStore, Map<string, number>>();
const turned = new EventTarget();

/** The account this window shows and pays from: the one last used, until this window opens another. */
export const openAccountOf = (walletId: string): number =>
  open.get(walletStore())?.get(walletId) ?? namesOf(walletId).lastUsed;

/** Tells when this window turns to another account, which a full browser never writes to the store. */
export function onTurned(tell: () => void): () => void {
  turned.addEventListener('turned', tell);
  return () => {
    turned.removeEventListener('turned', tell);
  };
}

/** Opens an account in this window, and remembers it for the next start if that can be saved. */
export function openAccount(walletId: string, account: number): void {
  assertWalletAccount(account);
  const store = walletStore();
  open.set(store, new Map(open.get(store)).set(walletId, account));
  turned.dispatchEvent(new Event('turned'));
  changed(walletId, (now) => ({ ...now, lastUsed: account }), { onlyIfThereIsRoom: true }).catch((cause: unknown) => {
    console.warn('Which account was open last was not saved.', cause);
  });
}
