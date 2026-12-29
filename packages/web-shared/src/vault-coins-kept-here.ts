/**
 * The deposit coins this device has believed for a vault: kept here, one row for each, so a vault's notes are found again
 * without the service, and handed to another signer as a sealed file. Each is only a candidate until the chain holds it.
 */
import { type FoundRow, isFields, type RecordsOfOne } from 'midnight-identity/store';
import { type KeysHeld, sealingWith } from 'vaults-core/core/company-key.js';
import { canonical, type Hex, parseCanonical, seal, type Sealed, unseal } from 'vaults-core/core/crypto.js';
import { keyForThePurpose, type Purpose } from 'vaults-core/core/sealed-records.js';

import {
  type InFlightOpener,
  openInFlight,
  overTheStore,
  sealInFlight,
  slotFor,
  vaultKey
} from './in-flight-on-this-device.js';
import { keysByPurpose, openedWithAnyEpoch } from './keys-by-purpose.js';
import { VaultMoneyKinds } from './kinds-in-the-wallets-store.js';

/** One coin as it is kept and handed over: its nonce and token as 64 lower-case hex characters, its value in decimal digits. */
export interface CoinKept {
  readonly nonce: string;
  readonly token: string;
  readonly value: string;
}

/** The coins this device keeps for each vault. */
export interface CoinsKeptHere {
  /** The vault's coins, and how many more are kept that cannot be read. */
  coins(vault: Hex): Promise<{ readonly coins: readonly CoinKept[]; readonly unread: number }>;
  /** Adds coins to what is kept for the vault; a coin kept already is kept once. */
  keep(
    vault: Hex,
    coins: readonly { readonly nonce: string; readonly token: string; readonly value: bigint | string }[]
  ): Promise<void>;
}

const HEX64 = /^[0-9a-f]{64}$/u;
const DIGITS = /^[1-9][0-9]*$/u;

const textOf = (x: unknown): string => (typeof x === 'string' ? x : '');

/** A coin in the one spelling kept, or null when it is not one. */
const coinKept = (c: unknown): CoinKept | null => {
  if (!isFields(c)) return null;
  const nonce = textOf(c.nonce).toLowerCase();
  const token = textOf(c.token).toLowerCase();
  const value = typeof c.value === 'bigint' ? c.value.toString() : textOf(c.value);
  return HEX64.test(nonce) && HEX64.test(token) && DIGITS.test(value) ? { nonce, token, value } : null;
};

const { coins: kind } = VaultMoneyKinds;

/** The coins kept on this device for this person: a row each, so nothing kept of one coin is written over by another. */
export function coinsKeptOnThisDevice(records: RecordsOfOne, me: InFlightOpener): CoinsKeptHere {
  const slotOf = (vault: Hex): string => slotFor(me, kind, vaultKey(vault));
  const coinIn = (vault: Hex, row: FoundRow | undefined): CoinKept | null => {
    if (row?.whole !== true) return null;
    try {
      return coinKept(openInFlight(me, kind, [vaultKey(vault), row.sub[1] ?? ''], row.value));
    } catch {
      return null; // counted by `coins` as one that cannot be read, and replaced by `keep`
    }
  };
  return {
    coins: async (vault) => {
      const [rows = []] = await overTheStore(() => records.read([{ kind, under: [slotOf(vault)] }]));
      const coins = rows.map((row) => coinIn(vault, row)).filter((c) => c !== null);
      return { coins, unread: rows.length - coins.length };
    },
    keep: async (vault, coins) => {
      const slot = slotOf(vault);
      const adding = new Map(
        coins
          .map((c) => coinKept(c))
          .filter((c) => c !== null)
          .map((c) => [slotFor(me, kind, vaultKey(vault), c.nonce, c.token, c.value), c])
      );
      if (adding.size === 0) return;
      const names = [...adding.keys()].map((its) => ({ kind, sub: [slot, its] }));
      await overTheStore(() =>
        records.change(names, (found) => ({
          put: [...adding].flatMap(([its, coin], i) =>
            coinIn(vault, found[i]?.[0]) === null
              ? [{ kind, sub: [slot, its], value: sealInFlight(me, kind, [vaultKey(vault), its], coin) }]
              : []
          ),
          answer: undefined
        }))
      );
    }
  };
}

/** The format a file of coins is written in, named so a file of anything else is never read as one. */
const COINS_FILE_FORMAT = 'confidential-accounts/vault-coins/v1';

/** A file of coins handed from one signer to another, refused by name when it is not one. */
class CoinsFileUnreadable extends Error {
  constructor(why: string) {
    super(
      `this is not a file of this vault's coins (${why}), so nothing in it was taken. Ask the signer who saved it to save it again.`
    );
    this.name = 'CoinsFileUnreadable';
  }
}

/** Whether a file's sealed part has the three fields of one; whether it opens is asked of the key. */
const isSealedText = (x: unknown): x is Sealed =>
  isFields(x) && Object.values(x).length > 0 && Object.values(x).every((field) => typeof field === 'string');

/** The company a file of coins is sealed for: its id, and the keys this device holds of it. */
export interface CoinsFileCompany {
  readonly id: string;
  readonly keys: KeysHeld;
}

const COINS_PURPOSE: Purpose = 'vaults';

/** The text of a file of a vault's coins, sealed for the company's signers, for the signer to save and hand to another signer. */
export const coinsFileText = (vault: Hex, coins: readonly CoinKept[], company: CoinsFileCompany): string => {
  const { key, epoch } = sealingWith(company.keys, 0);
  const body = {
    format: COINS_FILE_FORMAT,
    vault: String(vault).toLowerCase(),
    coins: coins.map((c) => coinKept(c)).filter((c) => c !== null)
  };
  return `${JSON.stringify({ format: COINS_FILE_FORMAT, epoch, sealed: seal(canonical(body), keyForThePurpose(key, company.id, COINS_PURPOSE)) }, null, 2)}\n`;
};

/** The coins a file names for this vault, each in the one spelling; a file of another company, vault or format is refused. */
export function coinsFileRead(text: string, vault: Hex, company: CoinsFileCompany): CoinKept[] {
  let outer: unknown;
  try {
    outer = JSON.parse(text);
  } catch {
    throw new CoinsFileUnreadable('it is not written as this product writes one');
  }
  if (!isFields(outer) || outer.format !== COINS_FILE_FORMAT || !isSealedText(outer.sealed))
    throw new CoinsFileUnreadable('it does not say it is a file of coins');
  const { sealed } = outer;
  let parsed: unknown;
  try {
    parsed = openedWithAnyEpoch(keysByPurpose(company.keys), (keys) =>
      parseCanonical(unseal(sealed, keyForThePurpose(keys, company.id, COINS_PURPOSE)))
    );
  } catch {
    throw new CoinsFileUnreadable(
      "it does not open with this company's key: it was sealed for another company, or under a key this device does not hold"
    );
  }
  if (!isFields(parsed) || parsed.format !== COINS_FILE_FORMAT)
    throw new CoinsFileUnreadable('what is sealed inside does not say it is a file of coins');
  if (textOf(parsed.vault).toLowerCase() !== String(vault).toLowerCase())
    throw new CoinsFileUnreadable('it is for another vault');
  if (!Array.isArray(parsed.coins)) throw new CoinsFileUnreadable('it holds no list of coins');
  return parsed.coins.map((c) => {
    const coin = coinKept(c);
    if (coin === null) throw new CoinsFileUnreadable('a coin in it is not a nonce, a token and an amount');
    return coin;
  });
}
