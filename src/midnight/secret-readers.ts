/** Every seat a vault's secret is sealed to, checked where it is approved: each seat held now with a published sealing
 * key, none missing or extra; and the roster's signers against the account. Pure. */
import { type AccountAddress, type CompanyLabel, readAccountAddress } from 'midnight-identity/profile/company-label';
import { recordsKeySignedBy } from 'midnight-identity/profile/records-key';

import { type LeafOf, type SeatOpening, walletKeyProvedBy } from '../core/seat-opening.js';
import type { RosterVaultKeys } from '../core/vault-keys.js';

type Key = { readonly tag: string; readonly value: string };

/** Who holds one of the company's vaults, as this signer's own wallet read it off the vault itself. */
export interface VaultAsTheWalletRead {
  /** The vault read, 64 hex characters. */
  readonly vault: string;
  /** The account the vault's own state says it is pinned to, 64 hex characters. */
  readonly account: string;
}

/** The company's directory as this device believes it: each seat's entry and opening, and what the vault worker made of each. */
export interface DirectoryAsBelieved {
  readonly seats: readonly { readonly seat: string; readonly opening?: SeatOpening; readonly retired: unknown }[];
  readonly leafOf: LeafOf | null;
}

/** Who holds the company's account, as this signer's own wallet read it from the chain: every seat. */
export interface SeatsAsTheWalletRead {
  /** Every seat the account holds now, 64 lower-case hex characters each. */
  readonly seats: readonly string[];
  /** Who holds the vault being approved, as the same wallet read it; null or absent when it read none. */
  readonly vault?: VaultAsTheWalletRead | null;
}

/** What the reader check takes: the seats a run seals a copy to, and who holds the account and vault on the chain. */
export interface SecretReadersToCheck {
  /** The seats the secret run seals a copy to, exactly as the run holds them. */
  readonly readers: readonly string[];
  /** Who holds the account and the vault, as this signer's wallet read it; null when it read nothing. */
  readonly seats: SeatsAsTheWalletRead | null;
  /** The seats that published a sealing key on the account, as this device read it: only these can be sealed to. */
  readonly sealable: readonly string[];
  /** The vault whose secret this is, 64 hex characters: the wallet's read must be of this one. */
  readonly vault: string;
  /** The company's account, 64 hex characters: the vault must be pinned to it. */
  readonly account: string;
  /** Each seat's name as the roster gives it, to name a signer left out; null or absent when the roster was not read. */
  readonly names?: ReadonlyMap<string, string> | null;
}

const fold = (h: string): string => String(h).trim().toLowerCase();
const idOf = (k: Key): string => `${fold(k.tag)}:${fold(k.value)}`;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What stopped a secret run, from a fixed set, so a screen can say what resolves it: a wallet re-read, keys given, or nothing a person can do. */
export const READER_REFUSAL = {
  walletReadNothing: 'wallet-read-nothing',
  keysNotGiven: 'keys-not-given',
  notSigned: 'not-signed',
  seatNotHeld: 'seat-not-held',
  rosterNotTheChains: 'roster-not-the-chains',
  readerNotASigner: 'reader-not-a-signer',
  signerLeftOut: 'signer-left-out',
  vaultNotTheCompanys: 'vault-not-the-companys',
  directoryUnread: 'directory-unread'
} as const;
export type ReaderRefusalCode = (typeof READER_REFUSAL)[keyof typeof READER_REFUSAL];

export interface ReaderRefusal {
  readonly code: ReaderRefusalCode;
  readonly says: string;
}

const refused = (code: ReaderRefusalCode, says: string): ReaderRefusal => ({ code, says });

/** What the roster check reads: every seated signer's keys, against the seats held and the directory believed. */
export interface RosterToCheck {
  /** The company's label, which every signer's records key is signed for. */
  readonly company: CompanyLabel;
  /** Every seated signer's vault keys, from the roster this device opened. */
  readonly roster: readonly RosterVaultKeys[];
  /** The company's account, 64 hex characters. */
  readonly account: string;
  readonly seats: Pick<SeatsAsTheWalletRead, 'seats'> | null;
  readonly directory: Pick<DirectoryAsBelieved, 'seats' | 'leafOf'> | null;
}

/** A signer whose keys passed: the id of their wallet key. */
interface SignerChecked {
  readonly id: string;
}

/** What a roster check holds while it goes through the signers: the account, the seats held and the directory's proofs. */
interface RosterChecked {
  readonly input: RosterToCheck;
  readonly account: AccountAddress | null;
  readonly seated: ReadonlySet<string>;
  readonly provedBySeat: ReadonlyMap<string, string>;
  readonly seatsSigned: Set<string>;
}

/** The wallet key each seat's opening proves for it, by seat: the one place a reader's wallet key is read from. */
const walletKeysProvedBySeat = (directory: Pick<DirectoryAsBelieved, 'seats' | 'leafOf'>): Map<string, string> => {
  const provedBySeat = new Map<string, string>();
  for (const x of directory.seats) {
    if (x.retired !== null || x.opening === undefined) continue;
    const proved = walletKeyProvedBy(x.opening, x.seat, directory.leafOf);
    if (proved !== null) provedBySeat.set(fold(x.seat), idOf(proved));
  }
  return provedBySeat;
};

/** Why one seated signer's keys are not the wallet's statement for a seat held now, the id of their wallet key, or
 * null for a signer who has not given and signed their keys yet. */
const signerRefusalOf = (entry: RosterVaultKeys, c: RosterChecked): ReaderRefusal | SignerChecked | null => {
  const { input, account, seated, provedBySeat, seatsSigned } = c;
  const keys = entry.keys;
  if (keys === null || keys.recordsKeyStatement === null || keys.recordsKeySeat === null) return null;
  if (
    account === null ||
    !recordsKeySignedBy(input.company, account, keys.committeeKey, {
      recordsKey: fold(keys.recordsKey),
      seat: fold(keys.recordsKeySeat),
      signature: fold(keys.recordsKeyStatement)
    })
  ) {
    return refused(
      'not-signed',
      `the key ${entry.name}'s copy of the secret would be sealed to was not signed by ${entry.name}'s own ` +
        'wallet, so it may not be theirs. Nothing is approved. They open the company with their wallet once to sign ' +
        'it again; if it still fails, contact support.'
    );
  }
  if (!seated.has(fold(keys.recordsKeySeat))) {
    return refused(
      'seat-not-held',
      `the seat ${entry.name}'s wallet signed their records key for is not one the company's ` +
        `account holds now, so ${entry.name} may have left, or been seated again since. Nothing is approved. If they are ` +
        "still a signer, they open the company's vaults on their own device once to sign it for the seat they hold now."
    );
  }
  if (seatsSigned.has(fold(keys.recordsKeySeat))) {
    return refused(
      'roster-not-the-chains',
      "two signers' records keys are signed for the same seat, so the list of " +
        'signers is not one this device can trust. Nothing is approved; contact support.'
    );
  }
  seatsSigned.add(fold(keys.recordsKeySeat));
  const id = idOf(keys.committeeKey);
  if (provedBySeat.get(fold(keys.recordsKeySeat)) !== id) {
    return refused(
      'not-signed',
      `the wallet key that signed ${entry.name}'s records key is not the one their seat on the company's account ` +
        "was made for, as the opening in their entry in the company's directory shows it, so their copy of the secret may not be theirs. " +
        "Nothing is approved. They open the company's vaults on their own device once to enter their seat again; if it still fails, " +
        'contact support.'
    );
  }
  return { id };
};

/** The signers against the account, before a vault is created: each one's given keys signed by their own wallet for a
 * seat held now, no seat or wallet twice; a signer who has given none yet is passed over. */
export function rosterRefusalOf(input: RosterToCheck): ReaderRefusal | null {
  const { seats } = input;
  if (seats === null) {
    return refused(
      READER_REFUSAL.walletReadNothing,
      "your wallet has not read who holds this company's account on the chain, so the people this vault's " +
        'secret is sealed to cannot be checked. Open the company with your wallet again, then try again.'
    );
  }
  const directory = input.directory;
  const account = readAccountAddress(fold(input.account));
  if (directory === null) {
    return refused(
      READER_REFUSAL.directoryUnread,
      "the company's directory could not be read, so whose seat each of the people this vault's secret is " +
        'sealed to holds cannot be checked. Reload the page, then try again.'
    );
  }
  const provedBySeat = walletKeysProvedBySeat(directory);
  const seated = new Set(seats.seats.map(fold));
  const checked: RosterChecked = { input, account, seated, provedBySeat, seatsSigned: new Set<string>() };

  /* The roster's seated signers, each with the wallet's statement over their records key and seat checked here. */
  const byCommittee = new Set<string>();
  for (const entry of input.roster) {
    const signer = signerRefusalOf(entry, checked);
    if (signer === null) continue;
    if ('code' in signer) return signer;
    if (byCommittee.has(signer.id)) {
      return refused(
        'roster-not-the-chains',
        'two seated signers give the same wallet key, so the list of signers is not one this device can trust. ' +
          'Nothing is approved; contact support.'
      );
    }
    byCommittee.add(signer.id);
  }
  return null;
}

/** Why a run's readers are not exactly the seats the account holds that published a sealing key, each once, on this
 * company's vault; or null. */
export function readerRefusalOf(input: SecretReadersToCheck): ReaderRefusal | null {
  const { seats } = input;
  const held = seats?.vault ?? null;
  if (seats === null || held === null || fold(held.vault) !== fold(input.vault)) {
    return refused(
      'wallet-read-nothing',
      'your wallet has not read who holds this vault on the chain, so the people its secret is ' +
        'sealed to cannot be checked. Open the company with your wallet again, then try again.'
    );
  }
  if (fold(held.account) !== fold(input.account)) {
    return refused(
      'vault-not-the-companys',
      'this vault, as your wallet read it on the chain, belongs to a different company account ' +
        'from this one, so its secret is not approved from here. Nothing is approved; contact support.'
    );
  }
  const readers = input.readers.map(fold);
  const sealable = new Set(input.sealable.map(fold));
  const seated = new Set(seats.seats.map(fold).filter((s) => sealable.has(s)));
  const extra = readers.filter((r) => !seated.has(r)).length;
  if (extra > 0) {
    return refused(
      'reader-not-a-signer',
      `this secret would also be sealed to ${plural(extra, 'key', 'keys')} that no signer of this company signed ` +
        'for, so somebody else could read it. Nothing is approved; reload the page, and if it happens again, contact support.'
    );
  }
  if (new Set(readers).size !== readers.length) {
    return refused(
      'reader-not-a-signer',
      'this secret would be sealed twice to the same signer, so its copies do not match the signers. Nothing is approved.'
    );
  }
  const missing = [...seated].filter((s) => !readers.includes(s));
  if (missing.length > 0) {
    const names = input.names ?? null;
    const whom =
      names === null
        ? `${plural(missing.length, 'signer', 'signers')} the company's account holds`
        : missing.map((s) => names.get(s) ?? s).join(', ');
    return refused(
      'signer-left-out',
      `this secret would not be sealed to ${whom}, so ${missing.length === 1 ? 'they' : 'those signers'} ` +
        "could not open the vault's records from their own recovery words. Nothing is approved; reload the page, and if " +
        'it happens again, contact support.'
    );
  }
  return null;
}
