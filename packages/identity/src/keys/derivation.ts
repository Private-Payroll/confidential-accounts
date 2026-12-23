/** Every key a person holds, derived from one secret by the wallet SDK's own path, so another Midnight wallet given the same
 * words finds the same money. A seed of the wrong length opens a different wallet in silence, so nothing takes one here. */
import { generateMnemonicWords, HDWallet, Roles, validateMnemonic } from '@midnightntwrk/wallet-sdk-hd';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { entropyToMnemonic, mnemonicToEntropy, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

/** 32 bytes of entropy — 256 bits, which is what BIP-39 spells as 24 words. */
export const SECRET_BYTES = 32;

/** The only phrase length this library accepts. See `identityFromWords`. */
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

/** The person's money keys. Account 0, index 0 — one address per person. */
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

export type Purpose = (typeof Purposes)[keyof typeof Purposes];

export type DerivationFailure =
  /** The entropy handed in was not 32 bytes. */
  | 'secret-wrong-length'
  /** Not a valid BIP-39 phrase, or not twenty-four words. */
  | 'not-a-recovery-phrase'
  /** `HDWallet.fromSeed` refused the seed. */
  | 'seed-rejected'
  /** The SDK returned `keyOutOfBounds`, or an index we will not derive at. */
  | 'key-out-of-bounds'
  /** `moneyAt(1)` — the authority compartment is not a wallet. */
  | 'account-reserved';

export class DerivationError extends Error {
  readonly code: DerivationFailure;
  constructor(code: DerivationFailure, message: string) {
    super(message);
    this.name = 'DerivationError';
    this.code = code;
  }
}

/** The money account. Standard, and readable by any Midnight wallet. */
const MONEY_ACCOUNT = 0;
/** One address per person: a shielded wallet is started with one key and never sees coins sent to another index. */
const MONEY_INDEX = 0;

/** The one SDK path the authority keys stand on. Any wallet would offer account 1's own keys as a second wallet, so every
 * authority key is an HKDF expansion of this root, and none of them is a spending key at any path. */
const AUTHORITY_ACCOUNT = 1;
const AUTHORITY_ROOT_ROLE = Roles.NightExternal;
const AUTHORITY_ROOT_INDEX = 0;

/** The HKDF salt. Changing it changes every credential in existence, which is a migration and not a patch. */
const AUTHORITY_SALT = new TextEncoder().encode('midnight-identity/authority/v1');

/** The bound of a BIP-32 path component, kept for authority keys so that they could stand on such a path again. */
const MAX_INDEX = 2 ** 31;

/** A person's keys, all of them produced on demand from one secret. */
export interface Identity {
  /** The twenty-four words. Shown only if somebody asks to export. */
  readonly words: readonly string[];
  /** Account 0. What another wallet would find from the same words. */
  readonly money: MoneyKeys;
  /** The money keys of a numbered account, each a separate wallet: 0 is `money`, and 1 is always refused, because its key is
   * the authority root and would be handed out as a spending key. */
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

/** The secret behind a phrase, its checksum checked: `mnemonicToSeedSync` checks nothing, and one mistyped word would open a
 * different wallet in silence. */
export function secretFromWords(words: readonly string[] | string): Secret {
  const phrase = phraseOf(words);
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

/**
 * A person, from their words.
 *
 * @throws for a shorter phrase, though BIP-39 allows it: it carries a shorter secret, which its own recovery pieces could not
 *   rebuild into an identity later
 */
export function identityFromWords(words: readonly string[] | string): Identity {
  const phrase = phraseOf(words);
  const secret = secretFromWords(phrase);
  if (secret.length !== SECRET_BYTES) {
    throw new DerivationError(
      'not-a-recovery-phrase',
      `this library uses ${WORD_COUNT}-word recovery phrases and that one has ` +
        `${phrase.split(' ').length}. It is a valid phrase, and a wallet built from it here ` +
        'could not be recovered from its own pieces later — so it is refused now rather ' +
        'than when it matters.'
    );
  }
  return build(phrase);
}

/** A person, from their secret. The path a new sign-up takes. */
export function identityFromSecret(secret: Secret): Identity {
  return build(wordsFromSecret(secret).join(' '));
}

function build(phrase: string): Identity {
  /* The caller has checked the phrase. The authority keys' tests hold this seed to the one `seedFromWords` gives. */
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
    if (account === AUTHORITY_ACCOUNT) {
      throw new DerivationError(
        'account-reserved',
        `account ${AUTHORITY_ACCOUNT} is the authority compartment, not a wallet. Its NIGHT ` +
          'key is the root every login and device credential expands from, so offering it ' +
          'as a wallet would put a spending key on screens and servers that only ever ' +
          'expect credentials. Subwallets start at account 2.'
      );
    }
    if (account === MONEY_ACCOUNT) return keys;
    return deriveMoneyKeys(account);
  };

  const rootResult = hd
    .selectAccount(AUTHORITY_ACCOUNT)
    .selectRole(AUTHORITY_ROOT_ROLE)
    .deriveKeyAt(AUTHORITY_ROOT_INDEX);
  if (rootResult.type !== 'keyDerived') {
    throw new DerivationError('key-out-of-bounds', 'the wallet SDK could not derive the authority root');
  }
  const authorityRoot = rootResult.key;

  const authority = (purpose: Purpose, index: number): AuthorityKey => {
    if (!Number.isSafeInteger(index) || index < 0 || index >= MAX_INDEX) {
      throw new DerivationError(
        'key-out-of-bounds',
        `an authority index must be a whole number from 0 to ${MAX_INDEX - 1}; got ${index}`
      );
    }
    const info = new TextEncoder().encode(`${purpose}/${index}`);
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- this brand is given here and nowhere else
    return hkdf(sha256, authorityRoot, AUTHORITY_SALT, info, 32) as AuthorityKey;
  };

  /* `hd.clear()` must not be called here: it wipes the root key in place, and with it every handle already issued. */
  return Object.freeze({
    words: Object.freeze(phrase.split(' ')),
    money: keys,
    moneyAt,
    authority
  });
}

/** Twenty-four fresh words. The SDK's own generator, at its default strength. */
export function newWords(): string[] {
  return generateMnemonicWords();
}
