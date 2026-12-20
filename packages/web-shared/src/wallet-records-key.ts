/** Asks the signed-in person's own wallet to sign their records key for the seat they hold and to say who holds the
 * company's account now, every answer checked against this page's own expectations; no key crosses. */
import {
  type AddressesAndBalancesShown,
  readAddressesAndBalancesAnswer
} from 'midnight-identity/profile/addresses-and-balances';
import type { AccountAddress, CompanyLabel, VaultAddress } from 'midnight-identity/profile/company-label';
import {
  type AccountHoldersRead,
  type AccountRoleEntry,
  type AccountSeats,
  type DirectoryEntryStatement,
  readHoldersAnswer,
  readRecordsKeyAnswer,
  type RecordsKeyStatement,
  type VaultHolders
} from 'midnight-identity/profile/records-key';
import { type FirstSecretShown, type InvitedBy, REQUEST_SCHEMA } from 'midnight-identity/profile/request';
import type { WalletIndexer } from 'midnight-identity/profile/unlock';

import { randomBytes, toHex } from '../../../src/core/crypto.js';
import { askWallet, type Openable, type WalletDialog } from './wallet-sign-in.js';

/** How long the wallet has to answer. */
const RECORDS_KEY_WINDOW_MS = 10 * 60_000;

const RECORDS_KEY_PURPOSE =
  "So the other signers' devices can check that the copy of a vault's secret kept for you is one your own recovery " +
  'words open. Your wallet signs your records key for your seat, and says who holds your company now.';

class WalletDidNotSignRecordsKey extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'WalletDidNotSignRecordsKey';
  }
}

export interface RecordsKeyAsked {
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  /** This person's seat on the account, 64 lower-case hex characters. */
  readonly seat: string;
  /** The vault whose secret is about to be approved, when there is one: the wallet reads who holds it. */
  readonly vault?: VaultAddress;
  /** This person's filing key, when their directory entry is to be signed in the same press. */
  readonly signingKey?: string;
  /** The invitation this person joined by, for a wallet that has not kept this company's account yet: it keeps the
   * account that invitation names, and signs for no other. */
  readonly invitedBy?: InvitedBy;
  /** Each records key `vault`'s first secret will be sealed to, with its name here, shown to the person: a
   * confirmation, not a lock, since the chain accepts the approval on the seat's own key alone. */
  readonly firstSecret?: FirstSecretShown;
  readonly atOrigin: string;
  readonly name: string;
  readonly rdns: string;
  readonly now?: () => number;
  readonly nonce?: string;
}

/** The ask on the wire. */
const recordsKeyAsk = (parts: {
  name: string;
  rdns: string;
  purpose: string;
  nonce: string;
  expiresAt: number;
  company: CompanyLabel;
  account: AccountAddress;
  seat: string;
  vault?: VaultAddress;
  signingKey?: string;
  invitedBy?: InvitedBy;
  firstSecret?: FirstSecretShown;
}) =>
  Object.freeze({
    schema: REQUEST_SCHEMA,
    kind: 'records-key' as const,
    requester: Object.freeze({ name: parts.name, rdns: parts.rdns }),
    purpose: parts.purpose,
    nonce: parts.nonce,
    expiresAt: parts.expiresAt,
    company: parts.company,
    account: parts.account,
    seat: parts.seat.toLowerCase(),
    ...(parts.vault === undefined ? {} : { vault: parts.vault.toLowerCase() }),
    ...(parts.signingKey === undefined ? {} : { signingKey: parts.signingKey.toLowerCase() }),
    ...(parts.invitedBy === undefined ? {} : { invitedBy: parts.invitedBy }),
    ...(parts.firstSecret === undefined
      ? {}
      : {
          firstSecret: {
            readers: parts.firstSecret.readers.map((r) => ({
              key: r.key.toLowerCase(),
              ...(r.name === undefined ? {} : { name: r.name })
            }))
          }
        })
  });

/** What comes back, checked: the statement, the committee key it verifies against, and who holds the account. */
export interface RecordsKeySigned {
  readonly committeeKey: { readonly tag: string; readonly value: string };
  readonly statement: RecordsKeyStatement;
  readonly seats: AccountSeats;
  /** Who holds the vault asked about, as the wallet read it; null when no vault was asked about. */
  readonly vault: VaultHolders | null;
  /** This person's directory entry, signed in the same press; null when no filing key was named. */
  readonly entry: DirectoryEntryStatement | null;
}

export async function askWalletToSignRecordsKey(
  view: Openable,
  walletOrigin: string,
  ask: RecordsKeyAsked,
  dialog?: WalletDialog
): Promise<RecordsKeySigned> {
  const now = ask.now ?? (() => Date.now());
  const nonce = ask.nonce ?? toHex(randomBytes(16));
  const answer = await askWallet(
    view,
    walletOrigin,
    recordsKeyAsk({
      name: ask.name,
      rdns: ask.rdns,
      purpose: RECORDS_KEY_PURPOSE,
      nonce,
      expiresAt: now() + RECORDS_KEY_WINDOW_MS,
      company: ask.company,
      account: ask.account,
      seat: ask.seat,
      ...(ask.vault === undefined ? {} : { vault: ask.vault }),
      ...(ask.signingKey === undefined ? {} : { signingKey: ask.signingKey }),
      ...(ask.invitedBy === undefined ? {} : { invitedBy: ask.invitedBy }),
      ...(ask.firstSecret === undefined ? {} : { firstSecret: ask.firstSecret })
    }),
    dialog
  );
  const read = readRecordsKeyAnswer(answer, {
    atOrigin: ask.atOrigin,
    expectingNonce: nonce,
    company: ask.company,
    account: ask.account,
    seat: ask.seat.toLowerCase(),
    ...(ask.vault === undefined ? {} : { vault: ask.vault.toLowerCase() }),
    ...(ask.signingKey === undefined ? {} : { signingKey: ask.signingKey.toLowerCase() })
  });
  if (!read.ok) {
    const refused = read as Extract<typeof read, { ok: false }>;
    throw new WalletDidNotSignRecordsKey(refused.code, refused.says);
  }
  return {
    committeeKey: read.committeeKey,
    statement: read.statement,
    seats: read.seats,
    vault: read.vault,
    entry: read.entry
  };
}

/* ------------------------------------------------------------------ who holds it, with no press */

const HOLDERS_WINDOW_MS = 2 * 60_000;
const HOLDERS_PURPOSE =
  "So this page believes only what your company's signers filed: your wallet says who holds your company now, as it reads " +
  'the network. Nothing is signed and nothing private is shared.';

class WalletDidNotSayWhoHolds extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'WalletDidNotSayWhoHolds';
  }
}

export interface HoldersAsked {
  readonly company: CompanyLabel;
  readonly account: AccountAddress;
  /** Asks whether the founding seat's sealing key and its wrap of the pay key are on the account. */
  readonly foundingSealed?: true;
  /** Entries of the account's map of roles to ask about; the answer then says what the account holds under each. */
  readonly roles?: readonly string[];
  readonly atOrigin: string;
  readonly name: string;
  readonly rdns: string;
  readonly now?: () => number;
  readonly nonce?: string;
}

/** What comes back, checked: who holds the account, what it has adopted, and the account it was read for. */
export interface HoldersRead {
  readonly holders: AccountHoldersRead;
  /** Present exactly when the ask asked whether the founding seat has sealed. */
  readonly foundingSealed?: boolean;
  /** Present exactly when the ask named entries of the account's map of roles: each one, in the order asked. */
  readonly roles?: readonly AccountRoleEntry[];
  /** The indexer the wallet read through, which this device reads the company's vaults through; null when it said none. */
  readonly indexer: WalletIndexer | null;
}

/** Who holds the company now, as the person's own wallet reads the chain: answered with no press, since nothing
 * private is asked and nothing is signed. Asked afresh for every read that believes a filing. */
export async function askWalletWhoHolds(
  view: Openable,
  walletOrigin: string,
  ask: HoldersAsked,
  dialog?: WalletDialog
): Promise<HoldersRead> {
  const now = ask.now ?? (() => Date.now());
  const nonce = ask.nonce ?? toHex(randomBytes(16));
  const answer = await askWallet(
    view,
    walletOrigin,
    Object.freeze({
      schema: REQUEST_SCHEMA,
      kind: 'holders' as const,
      requester: Object.freeze({ name: ask.name, rdns: ask.rdns }),
      purpose: HOLDERS_PURPOSE,
      nonce,
      expiresAt: now() + HOLDERS_WINDOW_MS,
      company: ask.company,
      account: ask.account,
      ...(ask.foundingSealed === undefined ? {} : { foundingSealed: ask.foundingSealed }),
      ...(ask.roles === undefined ? {} : { roles: [...ask.roles] })
    }),
    dialog
  );
  const read = readHoldersAnswer(answer, {
    atOrigin: ask.atOrigin,
    expectingNonce: nonce,
    company: ask.company,
    account: ask.account,
    ...(ask.foundingSealed === undefined ? {} : { foundingSealed: ask.foundingSealed }),
    ...(ask.roles === undefined ? {} : { roles: ask.roles })
  });
  if (!read.ok) {
    const refused = read as Extract<typeof read, { ok: false }>;
    throw new WalletDidNotSayWhoHolds(refused.code, refused.says);
  }
  return {
    holders: read.holders,
    ...(read.foundingSealed === undefined ? {} : { foundingSealed: read.foundingSealed }),
    ...(read.roles === undefined ? {} : { roles: read.roles }),
    indexer: read.indexer
  };
}

/* ------------------------------------------------------------------ the private address and the balances, after one press */

const ADDRESSES_AND_BALANCES_WINDOW_MS = 10 * 60_000;
const ADDRESSES_AND_BALANCES_PURPOSE =
  'So this page can show you where your wallet receives privately and what it holds: your wallet shows you exactly what ' +
  'it will hand over, and hands it over only if you press. Nothing is signed.';

/** The wallet's answer was not believed: `code` says why (`not-an-answer`, `origin-mismatch`, `nonce-mismatch`). */
export class WalletDidNotShowAddressesAndBalances extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'WalletDidNotShowAddressesAndBalances';
  }
}

interface AddressesAndBalancesAsked {
  readonly atOrigin: string;
  readonly name: string;
  readonly rdns: string;
  readonly now?: () => number;
  readonly nonce?: string;
}

/** Where the person's wallet receives privately and what it holds, handed over only on their press each time; a side
 * it could not read is null, never zero, and an answer carrying the public address is not believed.
 * @throws `WalletClosed` on a refusal, a decline or no answer; `WalletDidNotShowAddressesAndBalances` when not believed. */
export async function askWalletForAddressesAndBalances(
  view: Openable,
  walletOrigin: string,
  ask: AddressesAndBalancesAsked,
  dialog?: WalletDialog
): Promise<{ readonly shown: AddressesAndBalancesShown; readonly at: number }> {
  const now = ask.now ?? (() => Date.now());
  const nonce = ask.nonce ?? toHex(randomBytes(16));
  const answer = await askWallet(
    view,
    walletOrigin,
    Object.freeze({
      schema: REQUEST_SCHEMA,
      kind: 'addresses-and-balances' as const,
      requester: Object.freeze({ name: ask.name, rdns: ask.rdns }),
      purpose: ADDRESSES_AND_BALANCES_PURPOSE,
      nonce,
      expiresAt: now() + ADDRESSES_AND_BALANCES_WINDOW_MS
    }),
    dialog
  );
  const read = readAddressesAndBalancesAnswer(answer, { atOrigin: ask.atOrigin, expectingNonce: nonce });
  if (!read.ok) {
    const refused = read as Extract<typeof read, { ok: false }>;
    throw new WalletDidNotShowAddressesAndBalances(refused.code, refused.says);
  }
  return { shown: read.shown, at: read.at };
}
