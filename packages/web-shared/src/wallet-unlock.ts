import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type {
  CopyHandedIn,
  FoundingAsked,
  PayKeyCopyHandedIn,
  ServedHandedIn,
  TidyAsked
} from 'midnight-identity/profile/request';
import type {
  HeldScope,
  KeyringHandedIn,
  KeysRead,
  ReleaseFailure,
  SealedKeyring,
  WalletIndexer
} from 'midnight-identity/profile/unlock';
import { readKeyringRelease, readRelease } from 'midnight-identity/profile/unlock';
import { randomBytes, toHex } from 'vaults-core/core/crypto.js';
import {
  KEYRING_AND_COMPANY_PURPOSE,
  KEYRING_AND_NEW_COMPANY_PURPOSE,
  KEYRING_AND_OPENED_COMPANY_PURPOSE,
  KEYRING_PURPOSE,
  keyringAsk,
  UNLOCK_PURPOSE,
  UNLOCK_WINDOW_MS,
  unlockAsk
} from 'vaults-core/core/wallet-unlock.js';

import { askWallet, type Openable, type WalletDialog } from './wallet-sign-in.js';

/* Asking the wallet for a company's key or the saved keys' read: an answer is checked only against what this page chose
 * itself (its origin, its own nonce, the company it asked), and a key is kept in this tab alone. */

export type UnlockFailure = ReleaseFailure | 'person-mismatch' | 'wallet-refused';

export class UnlockRefused extends Error {
  readonly code: UnlockFailure;
  constructor(code: UnlockFailure, message: string) {
    super(message);
    this.name = 'UnlockRefused';
    this.code = code;
  }
}

export interface UnlockAsked {
  /** The company's label, from `POST /api/accounts/:id/unlock`. **Never from anything a caller sent.** */
  readonly company: CompanyLabel;
  /** The account that carries it, from the same answer, or null when there is none yet. */
  readonly account: AccountAddress | null;
  /** This page's own origin, as the browser knows it. Not a value we were sent. */
  readonly atOrigin: string;
  /** The requester's own words about itself. Untrusted by the wallet, shown as text. */
  readonly name: string;
  readonly rdns: string;
  /** Injectable so a test can drive the whole conversation with no browser. */
  readonly now?: () => number;
  readonly nonce?: string;
}

/** The company's key from the wallet, asked once and checked against what this page chose; `view` is the window, so a
 * test can drive the conversation. */
export async function askWalletToUnlock(
  view: Openable,
  walletOrigin: string,
  ask: UnlockAsked,
  dialog?: WalletDialog
): Promise<Uint8Array> {
  return (await askWalletToUnlockAndWhereItReads(view, walletOrigin, ask, dialog)).key;
}

/** The digests of the addresses the wallet holds, and the ask they were taken under: this page's own nonce, origin and
 * company. */
interface HeldAddresses {
  readonly scope: HeldScope;
  readonly digests: readonly string[];
}

/** `askWalletToUnlock`, with the indexer the wallet reads the chain through and digests of the addresses it holds, each
 * null when the wallet did not say. */
export async function askWalletToUnlockAndWhereItReads(
  view: Openable,
  walletOrigin: string,
  ask: UnlockAsked,
  dialog?: WalletDialog
): Promise<{ key: Uint8Array; indexer: WalletIndexer | null; held: HeldAddresses | null }> {
  const now = ask.now ?? (() => Date.now());
  /* Sixteen random bytes. It ties one answer to one question and is not a
   * secret; it is generated here because nobody else is a party to it. */
  const nonce = ask.nonce ?? toHex(randomBytes(16));

  const answer = await askWallet(
    view,
    walletOrigin,
    unlockAsk({
      name: ask.name,
      rdns: ask.rdns,
      purpose: UNLOCK_PURPOSE,
      nonce,
      expiresAt: now() + UNLOCK_WINDOW_MS,
      company: ask.company,
      account: ask.account
    }),
    dialog
  );

  /* Every expectation is this page's own: an answer for another origin, question or company is refused, since another
   * company's key would seal records nobody can open again. */
  const read = readRelease(answer, {
    atOrigin: ask.atOrigin,
    expectingNonce: nonce,
    forCompany: ask.company,
    forAccount: ask.account
  });
  if (read.ok === false) throw new UnlockRefused(read.code, read.says);
  return {
    key: read.key,
    indexer: read.indexer,
    held:
      read.held === null
        ? null
        : Object.freeze({
            scope: Object.freeze({ nonce, origin: ask.atOrigin, company: ask.company }),
            digests: read.held
          })
  };
}

export interface KeyringAsked {
  /** From this tab's own sign-in: the id the service gave the signed-in person. */
  readonly person: string;
  /** From this tab's own sign-in answer, or null when this tab does not know it. */
  readonly signedInAs: string | null;
  /** A company whose key is wanted too, its label from the unlock answer; `'new'` when the wallet is to draw the label of
   * a company this page is starting; else null. */
  readonly company: CompanyLabel | 'new' | null;
  /** The account that carries that label, from the same answer, or null. */
  readonly account: AccountAddress | null;
  readonly atOrigin: string;
  readonly name: string;
  readonly rdns: string;
  readonly now?: () => number;
  readonly nonce?: string;
  /** With `company: 'new'`: what the new company is founded with, and the saved keys the wallet writes its seat into. */
  readonly founding?: { readonly asked: FoundingAsked; readonly keyring: KeyringHandedIn };
  /** The saved keys as the service holds them, the served viewing keys and creation changes: the wallet answers with
   * what they hold that is not secret (`read`). With a founding, the founding's saved keys are these. */
  readonly keys?: {
    readonly keyring: KeyringHandedIn;
    readonly served: readonly ServedHandedIn[];
    readonly tidy: readonly TidyAsked[];
    /** With a named company: its seat's sealed copies of vaults' secrets, read off the chain, for the wallet to open. */
    readonly copies?: readonly CopyHandedIn[];
    /** With a named company on the chain: sealed copies of its pay keys, for the wallet to open its seat's own. */
    readonly payKeyCopies?: readonly PayKeyCopyHandedIn[];
  };
  /** With a named company and `keys`: the company the person opened, whose key the wallet gives only when its own chain
   * read confirms it; otherwise the saved keys are opened alone. */
  readonly companyIfOnChain?: boolean;
}

/** Asks the wallet once to read this person's saved keys, with a named company's key: the answer must carry the read
 * (no secret), and a founding's answer what it founded; anything else is refused. */
export async function askWalletForKeys(
  view: Openable,
  walletOrigin: string,
  ask: KeyringAsked,
  dialog?: WalletDialog
): Promise<{
  companyKey: Uint8Array | null;
  /** Public: the key the person sits on this company's vault committee with. */
  committeeKey: { tag: string; value: string } | null;
  /** The company the keys are for: the one asked about, or the one the wallet drew. */
  company: CompanyLabel | null;
  /** What the wallet founded a new company with, and the saved keys it sealed again with the seat in them; null for any other ask. */
  founding: { founded: Readonly<Record<string, unknown>>; sealed: SealedKeyring; ifVersion: number } | null;
  /** What the wallet read from the saved keys this page handed in. Its keys open the company's records, so it is secret. */
  read: KeysRead | null;
}> {
  const now = ask.now ?? (() => Date.now());
  const nonce = ask.nonce ?? toHex(randomBytes(16));
  const opened =
    ask.companyIfOnChain === true &&
    ask.company !== null &&
    ask.company !== 'new' &&
    ask.account !== null &&
    ask.keys !== undefined;
  const answer = await askWallet(
    view,
    walletOrigin,
    keyringAsk({
      name: ask.name,
      rdns: ask.rdns,
      purpose:
        ask.company === null
          ? KEYRING_PURPOSE
          : ask.company === 'new'
            ? KEYRING_AND_NEW_COMPANY_PURPOSE
            : opened
              ? KEYRING_AND_OPENED_COMPANY_PURPOSE
              : KEYRING_AND_COMPANY_PURPOSE,
      nonce,
      expiresAt: now() + UNLOCK_WINDOW_MS,
      person: ask.person,
      signedInAs: ask.signedInAs,
      company: ask.company === 'new' ? null : ask.company,
      account: ask.company === 'new' ? null : ask.account,
      drawLabel: ask.company === 'new',
      ...(opened ? { companyIfOnChain: true } : {}),
      ...(ask.company === 'new' && ask.founding !== undefined ? { founding: ask.founding } : {}),
      ...(ask.company !== 'new' && ask.keys !== undefined ? { keys: ask.keys } : {})
    }),
    dialog
  );
  const { atOrigin, person, signedInAs, company } = ask;
  const checked = readKeyringRelease(answer, {
    atOrigin,
    expectingNonce: nonce,
    person,
    signedInAs,
    forCompany: company === 'new' ? 'drawn' : company,
    forAccount: company === 'new' ? null : ask.account,
    handedIn: ask.keys !== undefined || ask.founding !== undefined,
    companyIfOnChain: opened
  });
  if (checked.ok === false) throw new UnlockRefused(checked.code, checked.says);
  return {
    companyKey: checked.companyKey,
    committeeKey: checked.committeeKey,
    company: checked.company,
    founding: checked.founding,
    read: checked.read
  };
}
