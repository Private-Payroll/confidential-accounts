/** Every key a person holds, from one secret: money keys by the wallet SDK's own path, so another Midnight wallet given the same
 * words finds the same money, and every other key from a SLIP-0021 tree of its own over the same seed. */
import { generateMnemonicWords, HDWallet, Roles, validateMnemonic } from '@midnightntwrk/wallet-sdk-hd';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

/** 32 bytes of entropy — 256 bits, which is what BIP-39 spells as 24 words. */
export const SECRET_BYTES = 32;

/** The only phrase length this library accepts. */
export const WORD_COUNT = 24;

/** What recovery cuts into pieces: the entropy, not the 64-byte seed stretched from it, which cannot be turned back into words. */
export type Secret = Uint8Array;

/* Both kinds of key are 32 bytes, and an address made from an authority key is valid and is one the person's wallet never
 * scans, so money sent to it is lost to them. The brands are private to this file, so mixing them up is a type error. */
declare const moneyBrand: unique symbol;
declare const authorityBrand: unique symbol;

/** 32 bytes that belong to the person's wallet. Safe to turn into an address. */
export type MoneyKey = Uint8Array & { readonly [moneyBrand]: true };
/** 32 bytes that prove who somebody is. NEVER an address, never on a chain. */
export type AuthorityKey = Uint8Array & { readonly [authorityBrand]: true };

/** One account's money keys. */
export interface MoneyKeys {
  /** Shielded. The address a salary is paid to. Role 3. */
  readonly zswap: MoneyKey;
  /** Dust — fees, if they ever pay their own. Role 2. */
  readonly dust: MoneyKey;
  /** Unshielded, if ever needed. Role 0. */
  readonly night: MoneyKey;
}

/** What an authority key is for. Each word is part of the derivation, so renaming one changes that key for every person who
 * exists; each has its own parent key, so no key that is released can derive one that is not. */
export const Purposes = {
  /** Proves you are you. Never on a transaction, never seen by the chain. */
  Login: 'login',
  /** One per device, so removing a device is removing a member. */
  Device: 'device',
  /** One per company, so no two employers see the same key. It is meant to be given away, so no other key hangs from it. */
  Seat: 'seat',
  /** The key another wallet locks a recovery piece to. It is published, it is no address, and nothing is ever paid to it. */
  Recovery: 'recovery',
  /** Seals the person's own facts, and never signs. Derived and not stored, so any device with the secret can open them. */
  Profile: 'profile',
  /** The parent of the per-company keys this wallet releases, expanded under a company's label (`profile/unlock.ts`). It is
   * never released itself, or its holder could derive every company's key. */
  Unlock: 'unlock',
  /** The key a company seals a notification to. It only opens, and its secret half never leaves the wallet; the per-company
   * unlock key would not do, because the company holds it. */
  Inbox: 'inbox',
  /** The parent of the key a person's own saved keys are sealed under at one site. The set spans companies, so it cannot be
   * sealed under any one company's key. Never released itself. */
  Keyring: 'keyring',
  /** The parent of the key a person votes with on who may change a vault's rules. Only its public half leaves the wallet:
   * whoever holds the secret can replace the proofs a vault accepts, and so move its money. */
  Maintenance: 'maintenance',
  /** The parent of the key a company's read grants are wrapped to for a reader. Only its public half leaves the wallet: a page
   * that could compute it would open every grant ever made to that reader. */
  Reader: 'reader'
} as const;

/** What an authority key is for. */
export type Purpose = (typeof Purposes)[keyof typeof Purposes];

/** Why a key could not be derived. */
export type DerivationFailure =
  /** The entropy handed in was not 32 bytes. */
  | 'secret-wrong-length'
  /** Not words of BIP-39's list, or words whose checksum does not hold. */
  | 'not-a-recovery-phrase'
  /** Not twenty-four of them. */
  | 'wrong-word-count'
  /** `HDWallet.fromSeed` refused the seed. */
  | 'seed-rejected'
  /** The SDK returned `keyOutOfBounds`, or an index we will not derive at. */
  | 'key-out-of-bounds';

/** A refused derivation; read `code`. */
export class DerivationError extends Error {
  readonly code: DerivationFailure;
  constructor(code: DerivationFailure, message: string) {
    super(message);
    this.name = 'DerivationError';
    this.code = code;
  }
}

/** The main wallet's account, the one another Midnight wallet opens first. */
const MONEY_ACCOUNT = 0;
/** One address per account: a shielded wallet is started with one key and never sees coins sent to another index. */
const MONEY_INDEX = 0;

/** The HMAC key SLIP-0021 starts its tree with, where BIP-32 has "Bitcoin seed": the two trees share the seed and nothing else. */
const SLIP21_ROOT = utf8ToBytes('Symmetric key seed');

/** The first label of every authority key. Changing it changes every credential in existence. */
const AUTHORITY_LABEL = 'midnight-identity';

/** The bound of a hardened BIP-32 path component, which an account is; an authority key's number has the same one. */
const MAX_INDEX = 2 ** 31;

/** A person's keys, all of them produced on demand from one secret. */
export interface Identity {
  /** Account 0: the main wallet, here and in any other Midnight wallet given the same words. */
  readonly money: MoneyKeys;
  /** The money keys of a numbered account, each a separate wallet: 0 is `money`, and every other is the account of the same
   * number in any Midnight wallet given the same words. */
  moneyAt(account: number): MoneyKeys;
  /** Cut fresh each time and never stored. `index` tells one company or device from another; the caller chooses it. */
  authority(purpose: Purpose, index: number): AuthorityKey;
}

/** Thirty-two fresh random bytes. The only place a new identity begins. */
export function newSecret(): Secret {
  return crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
}

/** A phrase from either shape it arrives in, lower-cased and re-spaced: people paste from notes and printed sheets, and BIP-39
 * is exact about both. */
function phraseOf(words: readonly string[] | string): string {
  const raw = Array.isArray(words) ? words.join(' ') : String(words);
  return raw.normalize('NFKD').trim().toLowerCase().split(/\s+/u).join(' ');
}

/** The words for a secret. */
export function wordsFromSecret(secret: Secret): string[] {
  if (secret?.length !== SECRET_BYTES) {
    throw new DerivationError(
      'secret-wrong-length',
      `a secret is ${SECRET_BYTES} bytes; got ${secret?.length ?? 'nothing'}. ` +
        'This is the entropy, not the 64-byte seed.'
    );
  }
  return entropyToMnemonic(secret, wordlist).split(' ');
}

/** How many letters must change to turn one word into the other. */
function lettersApart(one: string, other: string): number {
  let row = Array.from({ length: other.length + 1 }, (_, i) => i);
  for (const [i, letter] of [...one].entries()) {
    const next = [i + 1];
    for (const [j, theirs] of [...other].entries()) {
      const [above = 0, before = 0] = [row[j + 1], row[j]];
      next.push(Math.min(above + 1, (next[j] ?? 0) + 1, before + (letter === theirs ? 0 : 1)));
    }
    row = next;
  }
  return row[other.length] ?? 0;
}

/**
 * The first typed word that is on no list, by its place from 1, or null. The nearest word is named only where it is close
 * enough to be what was meant.
 */
export function firstUnknownWord(
  words: readonly string[] | string
): { readonly at: number; readonly typed: string; readonly nearest: string | null } | null {
  const typed = phraseOf(words)
    .split(' ')
    .filter((word) => word !== '');
  const at = typed.findIndex((word) => !wordlist.includes(word));
  const word = typed[at];
  if (word === undefined) return null;
  const beginsAlike = (known: string): number => [...known].findIndex((letter, i) => letter !== word[i]) >>> 0;
  const [nearest] = wordlist
    .map((known) => ({ known, apart: lettersApart(word, known) }))
    .filter(({ apart }) => apart <= 2)
    .sort((a, b) => a.apart - b.apart || beginsAlike(b.known) - beginsAlike(a.known));
  return { at: at + 1, typed: word, nearest: nearest?.known ?? null };
}

/**
 * The secret behind a wallet's words, its checksum checked: one mistyped word would otherwise open a different wallet in silence.
 *
 * @throws DerivationError `wrong-word-count` for any number but 24, though BIP-39 allows shorter ones: a shorter secret could not
 *   be rebuilt from its own recovery pieces later; `not-a-recovery-phrase` for words that do not belong together
 */
export function secretFromWords(words: readonly string[] | string): Secret {
  const phrase = phraseOf(words);
  const count = phrase === '' ? 0 : phrase.split(' ').length;
  if (count !== WORD_COUNT)
    throw new DerivationError('wrong-word-count', `a wallet has ${WORD_COUNT} words, and this has ${count}.`);
  if (!validateMnemonic(phrase)) {
    throw new DerivationError(
      'not-a-recovery-phrase',
      'that is not a valid recovery phrase. Every word must be from the BIP-39 ' +
        'list and the phrase carries its own checksum, so a single mistyped or ' +
        'reordered word fails here rather than silently opening a different wallet.'
    );
  }
  return mnemonicToEntropy(phrase, wordlist);
}

/** The 64-byte seed, exported so a test can compare it with the SDK's own. Never hand it on: given where the entropy is
 * wanted, it opens a different wallet in silence. */
export function seedFromWords(words: readonly string[] | string): Uint8Array {
  const phrase = phraseOf(words);
  if (!validateMnemonic(phrase)) {
    throw new DerivationError('not-a-recovery-phrase', 'that is not a valid recovery phrase.');
  }
  /* No passphrase: one would put the wallet where no other Midnight wallet looks. */
  return mnemonicToSeedSync(phrase);
}

/** A person, from their words. @throws DerivationError as `secretFromWords` does. */
export const identityFromWords = (words: readonly string[] | string): Identity =>
  identityFromSecret(secretFromWords(words));

/** A person, from their secret. The path a new sign-up takes. */
export function identityFromSecret(secret: Secret): Identity {
  return build(wordsFromSecret(secret).join(' '));
}

/**
 * The 32-byte key at a path of labels in the SLIP-0021 tree over `seed`. It is given the seed and never the wallet's tree, so no
 * path of it reaches an account.
 *
 * @param labels from the general to the particular; a number is written as a plain decimal
 */
export function slip21KeyAt(seed: Uint8Array, labels: readonly string[]): Uint8Array {
  const node = labels.reduce(
    (parent, label) => hmac(sha512, parent.subarray(0, 32), concatBytes(Uint8Array.of(0), utf8ToBytes(label))),
    hmac(sha512, SLIP21_ROOT, seed)
  );
  return node.slice(32);
}

function build(phrase: string): Identity {
  /*
   * The caller has checked the phrase. The tests of the authority keys check that this seed is the one `seedFromWords`
   * gives.
   */
  const seed = mnemonicToSeedSync(phrase);
  const result = HDWallet.fromSeed(seed);
  if (result.type !== 'seedOk') {
    throw new DerivationError(
      'seed-rejected',
      `the wallet SDK refused this seed: ${String((result as { error?: unknown }).error ?? 'no reason given')}`
    );
  }
  const hd = result.hdWallet;

  /* One call for all three roles, so no partial set of money keys can exist, and one function for every account. */
  const deriveMoneyKeys = (account: number): MoneyKeys => {
    const money = hd
      .selectAccount(account)
      .selectRoles([Roles.Zswap, Roles.Dust, Roles.NightExternal] as const)
      .deriveKeysAt(MONEY_INDEX);

    if (money.type !== 'keysDerived') {
      throw new DerivationError(
        'key-out-of-bounds',
        `the wallet SDK could not derive the money keys for roles ${money.roles.join(', ')}`
      );
    }

    /* eslint-disable @typescript-eslint/no-unsafe-type-assertion -- a brand is given here and nowhere else, to the keys of the
     * money roles. */
    return Object.freeze({
      zswap: money.keys[Roles.Zswap] as MoneyKey,
      dust: money.keys[Roles.Dust] as MoneyKey,
      night: money.keys[Roles.NightExternal] as MoneyKey
    });
    /* eslint-enable @typescript-eslint/no-unsafe-type-assertion */
  };

  const keys = deriveMoneyKeys(MONEY_ACCOUNT);

  const moneyAt = (account: number): MoneyKeys => {
    if (!Number.isSafeInteger(account) || account < 0 || account >= MAX_INDEX) {
      throw new DerivationError(
        'key-out-of-bounds',
        `a wallet account must be a whole number from 0 to ${MAX_INDEX - 1}; got ${account}`
      );
    }
    if (account === MONEY_ACCOUNT) return keys;
    return deriveMoneyKeys(account);
  };

  const authority = (purpose: Purpose, index: number): AuthorityKey => {
    if (!Number.isSafeInteger(index) || index < 0 || index >= MAX_INDEX) {
      throw new DerivationError(
        'key-out-of-bounds',
        `an authority index must be a whole number from 0 to ${MAX_INDEX - 1}; got ${index}`
      );
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- this brand is given here and nowhere else
    return slip21KeyAt(seed, [AUTHORITY_LABEL, purpose, String(index)]) as AuthorityKey;
  };

  /* `hd.clear()` must not be called here: it wipes the root key in place, and with it every handle already issued. */
  return Object.freeze({
    money: keys,
    moneyAt,
    authority
  });
}

/** Twenty-four fresh words. The SDK's own generator, at its default strength. */
export function newWords(): string[] {
  return generateMnemonicWords();
}
