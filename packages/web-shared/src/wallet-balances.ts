/** Asks the person's own wallet what it holds, with or without where it receives privately. */
import {
  type AddressesAndBalancesShown,
  type BalancesShown,
  readAddressesAndBalancesAnswer,
  readBalancesAnswer
} from 'midnight-identity/profile/addresses-and-balances';
import { REQUEST_SCHEMA } from 'midnight-identity/profile/request';
import { randomBytes, toHex } from 'vaults-core/core/crypto.js';

import { askWallet, type Openable, type WalletDialog } from './wallet-sign-in.js';

const BALANCES_WINDOW_MS = 10 * 60_000;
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

interface BalancesAsked {
  readonly atOrigin: string;
  readonly name: string;
  readonly rdns: string;
  readonly now?: () => number;
  readonly nonce?: string;
}

/** What the wallet showed, and the moment it says it did. */
interface Showed<Shown> {
  readonly shown: Shown;
  readonly at: number;
}

/** Sends the ask. Returns the wallet's answer, with the page's origin and the nonce that the answer must match. */
async function answered(
  view: Openable,
  walletOrigin: string,
  ask: BalancesAsked,
  own: { readonly purpose: string; readonly withoutAddress?: true },
  dialog: WalletDialog | undefined
): Promise<{ readonly answer: unknown; readonly expecting: { atOrigin: string; expectingNonce: string } }> {
  const now = ask.now ?? (() => Date.now());
  const nonce = ask.nonce ?? toHex(randomBytes(16));
  const answer = await askWallet(
    view,
    walletOrigin,
    Object.freeze({
      schema: REQUEST_SCHEMA,
      kind: 'addresses-and-balances' as const,
      requester: Object.freeze({ name: ask.name, rdns: ask.rdns }),
      nonce,
      expiresAt: now() + BALANCES_WINDOW_MS,
      ...own
    }),
    dialog
  );
  return { answer, expecting: { atOrigin: ask.atOrigin, expectingNonce: nonce } };
}

/** Where the person's wallet receives privately and what it holds, handed over only on their press each time; a side
 * it could not read is null, never zero, and an answer carrying the public address is not believed.
 * @throws `WalletClosed` on a refusal, a decline or no answer; `WalletDidNotShowAddressesAndBalances` when not believed. */
export async function askWalletForAddressesAndBalances(
  view: Openable,
  walletOrigin: string,
  ask: BalancesAsked,
  dialog?: WalletDialog
): Promise<Showed<AddressesAndBalancesShown>> {
  const own = { purpose: ADDRESSES_AND_BALANCES_PURPOSE };
  const { answer, expecting } = await answered(view, walletOrigin, ask, own, dialog);
  const read = readAddressesAndBalancesAnswer(answer, expecting);
  if (!read.ok) throw new WalletDidNotShowAddressesAndBalances(read.code, read.says);
  return { shown: read.shown, at: read.at };
}

/** What one account of the person's wallet holds, with no address: an answer that carries one is not believed. The rest is
 * as `askWalletForAddressesAndBalances`, and `purpose` is the page's own, which the wallet shows as text. */
export async function askWalletForBalances(
  view: Openable,
  walletOrigin: string,
  ask: BalancesAsked & { readonly purpose: string },
  dialog?: WalletDialog
): Promise<Showed<BalancesShown>> {
  const own = { purpose: ask.purpose, withoutAddress: true } as const;
  const { answer, expecting } = await answered(view, walletOrigin, ask, own, dialog);
  const read = readBalancesAnswer(answer, expecting);
  if (!read.ok) throw new WalletDidNotShowAddressesAndBalances(read.code, read.says);
  return { shown: read.shown, at: read.at };
}
