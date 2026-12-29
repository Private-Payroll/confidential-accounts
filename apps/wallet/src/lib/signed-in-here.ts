/** Which wallet of this browser answers a page: the one that last signed in to it, or the one the person picked for it. */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { OF_THE_BROWSER, WalletKinds } from 'midnight-identity/store';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';

import { heldWallets } from '../accounts/wallets-held.js';

type PageKind = typeof WalletKinds.signedInTo | typeof WalletKinds.pickedFor;

const LABEL = 'midnight-identity/signed-in-origin/v1';
/** The page is named by a digest, which keeps the list out of plain sight and no more: an origin is easy to guess. */
const pageOf = (origin: string): string =>
  bytesToHex(sha256(new TextEncoder().encode(`${LABEL}\n${origin}`))).slice(0, 32);

const noted = (kind: PageKind, origin: string): string | null => {
  const page = pageOf(origin);
  const rows = walletStore().of(OF_THE_BROWSER).drawn(kind) ?? [];
  const row = rows.find(({ sub }) => sub[0] === page);
  return row?.whole === true && typeof row.value === 'string' ? row.value : null;
};
const note = (kind: PageKind, origin: string, walletId: string): Promise<void> => {
  const row = { kind, sub: [pageOf(origin)], value: walletId };
  return walletStore()
    .of(OF_THE_BROWSER)
    .change([row], () => ({ put: [row], answer: undefined }));
};
const isHeld = (walletId: string): boolean => heldWallets().some(({ id }) => id === walletId);

/** Notes the wallet that answers a page's sign-in. @throws StorageError when it cannot be saved. */
export const rememberSignIn = (origin: string, walletId: string): Promise<void> =>
  note(WalletKinds.signedInTo, origin, walletId);

/** The wallet that last answered a sign-in from this page here, held or not, or null. */
export const walletSignedInTo = (origin: string): string | null => noted(WalletKinds.signedInTo, origin);

/** The same as the window before the passkey needs it: `gone` for a wallet this browser no longer holds. */
export type SignedInHere =
  { readonly of: 'none' } | { readonly of: 'here'; readonly walletId: string } | { readonly of: 'gone' };

export function signedInWalletHere(origin: string): SignedInHere {
  const walletId = walletSignedInTo(origin);
  if (walletId === null) return { of: 'none' };
  return isHeld(walletId) ? { of: 'here', walletId } : { of: 'gone' };
}

/** Notes the wallet picked from the list for a page. It says which passkey is asked for, never who signed in. */
export const rememberPick = (origin: string, walletId: string): Promise<void> =>
  note(WalletKinds.pickedFor, origin, walletId);

/** The wallet picked for this page, while this browser holds it, or null. */
export function pickedHere(origin: string): string | null {
  const walletId = noted(WalletKinds.pickedFor, origin);
  return walletId !== null && isHeld(walletId) ? walletId : null;
}

/** Why this wallet must not give a page a company's key, or null. Nothing noted refuses nothing: it says no more. */
export function whyNotThisWallet(origin: string, walletId: string): string | null {
  const answered = walletSignedInTo(origin);
  if (answered === null || answered === walletId) return null;
  return (
    `The last sign-in to ${origin} from this browser was answered by another of the wallets ` +
    "held here. A company's key is made from the wallet that gives it, so this wallet's key " +
    'is not the one that page is expecting, and anything saved under it could only ever be ' +
    'opened with this wallet. Open the wallet you signed in to that page with - the one that ' +
    'answered its last sign-in here, unless the page did not accept that sign-in. Signing in to that ' +
    'page again with this wallet also works, but signing out of it first drops anything it has ' +
    'not finished saving, such as a company that is not finished.'
  );
}
