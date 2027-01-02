import type { AccountAddress, CompanyLabel } from 'midnight-identity/profile/company-label';
import type {
  CopyHandedIn,
  FoundingAsked,
  PayKeyCopyHandedIn,
  ServedHandedIn,
  TidyAsked
} from 'midnight-identity/profile/request';
import { REQUEST_SCHEMA } from 'midnight-identity/profile/request';
import type { KeyringHandedIn } from 'midnight-identity/profile/unlock';

/* The wire shapes of the asks that open a company's key and a person's saved keys; neither carries an origin or
 * attributes, and `company` comes from the service's account record, never from a caller. */

/** What the wallet is opened with. `midnight-identity/profile/request`. */
export const UNLOCK_KIND = 'unlock' as const;

/** The wire shape of an unlock. `company` travels whole, never shortened, folded or hashed: a selector narrower than
 * what it selects can be ground. */
export interface UnlockAsk {
  readonly schema: typeof REQUEST_SCHEMA;
  readonly kind: typeof UNLOCK_KIND;
  readonly requester: { readonly name: string; readonly rdns: string };
  readonly purpose: string;
  readonly nonce: string;
  readonly expiresAt: number;
  /** The company's label. */
  readonly company: CompanyLabel;
  /** The account that carries it; absent for a company with no account yet. */
  readonly account?: AccountAddress;
}

export const unlockAsk = (parts: {
  name: string;
  rdns: string;
  purpose: string;
  nonce: string;
  expiresAt: number;
  company: CompanyLabel;
  account: AccountAddress | null;
}): UnlockAsk =>
  Object.freeze({
    schema: REQUEST_SCHEMA,
    kind: UNLOCK_KIND,
    requester: Object.freeze({ name: parts.name, rdns: parts.rdns }),
    purpose: parts.purpose,
    nonce: parts.nonce,
    expiresAt: parts.expiresAt,
    company: parts.company,
    ...(parts.account !== null ? { account: parts.account } : {})
  });

/**
 * The purpose the wallet shows beside the company and the origin it observed. It says what the key does and does not
 * do, because nobody can see afterwards how it was used.
 */
export const UNLOCK_PURPOSE =
  "So this page can open your company's records on this device. The key is made by your " +
  'wallet for this one company, it is never sent to our servers, and it is forgotten ' +
  'when you close the tab.';

/** How long an unlock ask is good for. The wallet refuses an expired one. */
export const UNLOCK_WINDOW_MS = 5 * 60_000;

/**
 * Asks the wallet for the key that seals one person's saved keys on this site. There is one set for all their
 * companies, so the key belongs to the person, never to a company.
 */
export const KEYRING_KIND = 'keyring' as const;

export interface KeyringAsk {
  readonly schema: typeof REQUEST_SCHEMA;
  readonly kind: typeof KEYRING_KIND;
  readonly requester: { readonly name: string; readonly rdns: string };
  readonly purpose: string;
  readonly nonce: string;
  readonly expiresAt: number;
  /** The id this site gave the signed-in person, from the sign-in: an ingredient of the key. */
  readonly person: string;
  /**
   * The address this tab signed in as. It is never used to make the key; the wallet only answers if one of its accounts
   * has that address.
   */
  readonly signedInAs?: string;
  /** A company whose key is wanted in the same answer, by label, and the account the wallet reads it off. */
  readonly company?: CompanyLabel;
  readonly account?: AccountAddress;
  /** The wallet draws a new company's label and answers with it and the founding seat's keys; never with `company`. */
  readonly drawLabel?: true;
  /**
   * Used with `company`, `account` and the saved keys. The wallet gives the key of the company the person opened only
   * if its own read of the chain shows that account carrying the label; otherwise it opens the saved keys alone.
   */
  readonly companyIfOnChain?: true;
  /** With `drawLabel` only: the new company's name and founding signer. */
  readonly founding?: FoundingAsked;
  /** The saved keys as the service holds them, which the wallet opens itself; with a founding, the seat is written into them. */
  readonly keyring?: KeyringHandedIn;
  /** Each listed company's viewing key wrapped to its seats, with its inbox public key, for the wallet to open its own. */
  readonly served?: readonly ServedHandedIn[];
  /** Changes to kept creations the page asks for. */
  readonly tidy?: readonly TidyAsked[];
  /**
   * With `company`: sealed copies of its vaults' secrets, kept off the chain for this person's seat, for the wallet to
   * open with the seat's key.
   */
  readonly copies?: readonly CopyHandedIn[];
  /** With `company` and `account`: sealed copies of the company's pay keys, for the wallet to open its seat's own. */
  readonly payKeyCopies?: readonly PayKeyCopyHandedIn[];
}

export const keyringAsk = (parts: {
  name: string;
  rdns: string;
  purpose: string;
  nonce: string;
  expiresAt: number;
  person: string;
  signedInAs: string | null;
  company: CompanyLabel | null;
  account: AccountAddress | null;
  drawLabel?: boolean;
  companyIfOnChain?: boolean;
  founding?: { readonly asked: FoundingAsked; readonly keyring: KeyringHandedIn };
  keys?: {
    readonly keyring: KeyringHandedIn;
    readonly served: readonly ServedHandedIn[];
    readonly tidy: readonly TidyAsked[];
    readonly copies?: readonly CopyHandedIn[];
    readonly payKeyCopies?: readonly PayKeyCopyHandedIn[];
  };
}): KeyringAsk =>
  Object.freeze({
    schema: REQUEST_SCHEMA,
    kind: KEYRING_KIND,
    requester: Object.freeze({ name: parts.name, rdns: parts.rdns }),
    purpose: parts.purpose,
    nonce: parts.nonce,
    expiresAt: parts.expiresAt,
    person: parts.person,
    /* Absent rather than null on the wire when unknown, so the wallet's screen can
     * say that this page does not know which address it signed in as. */
    ...(parts.signedInAs !== null ? { signedInAs: parts.signedInAs } : {}),
    ...(parts.company !== null ? { company: parts.company } : {}),
    ...(parts.account !== null ? { account: parts.account } : {}),
    ...(parts.drawLabel === true ? { drawLabel: true as const } : {}),
    ...(parts.companyIfOnChain === true && parts.company !== null && parts.drawLabel !== true
      ? { companyIfOnChain: true as const }
      : {}),
    ...(parts.drawLabel === true && parts.founding !== undefined
      ? { founding: parts.founding.asked, keyring: parts.founding.keyring }
      : {}),
    ...(parts.drawLabel !== true && parts.keys !== undefined
      ? {
          keyring: parts.keys.keyring,
          served: parts.keys.served,
          ...(parts.keys.tidy.length > 0 ? { tidy: parts.keys.tidy } : {})
        }
      : {}),
    ...(parts.drawLabel !== true &&
    parts.company !== null &&
    parts.keys?.copies !== undefined &&
    parts.keys.copies.length > 0
      ? { copies: parts.keys.copies }
      : {}),
    ...(parts.drawLabel !== true &&
    parts.account !== null &&
    parts.keys?.payKeyCopies !== undefined &&
    parts.keys.payKeyCopies.length > 0
      ? { payKeyCopies: parts.keys.payKeyCopies }
      : {})
  });

/** What the person is being asked for, beside what the wallet itself says it gives. */
export const KEYRING_PURPOSE =
  'So this page can read every company you belong to on this site: your wallet opens the keys saved for you and ' +
  "gives this page the keys that read them. Your seats' keys, and the key your saved keys open with, stay in your " +
  'wallet.';

/** The purpose when one company's key is asked for in the same answer. */
export const KEYRING_AND_COMPANY_PURPOSE =
  'So this page can read your companies here and work out your payslip key for this company: your wallet opens the ' +
  "keys saved for you and gives this page the keys that read them. Your seats' keys stay in your wallet.";

/**
 * The purpose when the saved keys are opened and the company the person opened is also named, so the page can read its
 * vault balances.
 */
export const KEYRING_AND_OPENED_COMPANY_PURPOSE =
  'So this page can read every company you belong to on this site and the vault balances of the company you opened: ' +
  "your wallet opens the keys saved for you and gives this page the keys that read them. Your seats' keys stay in your wallet.";

/**
 * The purpose when the page starts a company with this person as its founding signer. The label is public: the account
 * is created with it, and every signer's wallet makes its keys from it.
 */
export const KEYRING_AND_NEW_COMPANY_PURPOSE =
  'So this page can start a new company with you as its founding signer. Your wallet makes up its label, which goes ' +
  "to our servers, and writes your new seat into your saved keys itself. Your seat's keys stay in your wallet.";
