/**
 * What a wallet hands a page when its person agrees to show what one of their accounts holds, and where it is paid in private.
 * Nothing here is signed. The public address is never in it: with it a page could follow every public payment.
 */
import { usableOrigin } from './origin.js';
import type { AddressesAndBalancesRequest } from './request.js';

export const ADDRESSES_AND_BALANCES_SCHEMA = 'midnight-identity/addresses-and-balances/v1';

/** Which side of a wallet an amount is on: private coins only its owner sees, or public ones anybody can read on the network. */
export type Visibility = 'private' | 'public';

/** One token's amount on one side. */
export interface HeldAmount {
  /** The token's own identifier as the ledger writes it: sixty-four lower-case hex characters. */
  readonly token: string;
  /** Whole smallest units, as decimal digits. */
  readonly amount: string;
  readonly visibility: Visibility;
}

/** What the screen showed of the balances, and so exactly what is handed over. A side that was not read is said, never shown as none. */
export interface BalancesShown {
  /** Each side's token of sixty-four zeros, even at none of it, and every other token held. Zeros are NIGHT on the public side alone. */
  readonly balances: readonly HeldAmount[];
  /** The moment each side's amounts were true of, or null when that side could not be read. */
  readonly read: { readonly private: number | null; readonly public: number | null };
}

/** The same with the wallet's private receiving address, in its text form. */
export interface AddressesAndBalancesShown extends BalancesShown {
  readonly addresses: { readonly private: string };
}

export interface AddressesAndBalances extends BalancesShown {
  /** Absent where the page asked for no address. */
  readonly addresses?: AddressesAndBalancesShown['addresses'];
  readonly schema: typeof ADDRESSES_AND_BALANCES_SCHEMA;
  /** The page as the browser saw it: for that page's own check, and proof of nothing. */
  readonly origin: string;
  readonly nonce: string;
  readonly at: number;
}

export class AddressesAndBalancesRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AddressesAndBalancesRefused';
  }
}

const DIGITS = /^(0|[1-9][0-9]{0,38})$/u;
const TOKEN = /^[0-9a-f]{64}$/u;
const ADDRESS = /^[\x21-\x7e]{40,200}$/u;
/** How every private receiving address begins; a public one begins otherwise. */
const PRIVATE_ADDRESS = /^mn_shield-addr_/u;
const VISIBILITIES: readonly Visibility[] = ['private', 'public'];

const isMoment = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/** Why this is not the one private address, or null when it is. */
function whyNotTheAddress(addresses: unknown): string | null {
  if (!isObject(addresses)) return 'it does not carry a private address';
  if (Object.keys(addresses).some((k) => k !== 'private')) return 'it carries an address beside the private one';
  const address = String(addresses['private']);
  return ADDRESS.test(address) && PRIVATE_ADDRESS.test(address) ? null : 'its address is not a private one';
}

const isHeldAmount = (value: unknown): value is HeldAmount =>
  isObject(value) &&
  TOKEN.test(String(value['token'])) &&
  DIGITS.test(String(value['amount'])) &&
  VISIBILITIES.some((side) => side === value['visibility']);

/** Why these are not one whole reading of both sides, or null when they are. */
function whyNotTheBalances(read: unknown, balances: unknown): string | null {
  if (!isObject(read) || !isMoment(read['private']) || !isMoment(read['public']))
    return 'it does not say when each side was read';
  if (!Array.isArray(balances)) return 'it carries no balances';
  const seen = new Set<string>();
  for (const held of balances) {
    if (!isHeldAmount(held)) return 'one of its balances is not a token, an amount and a side';
    if (read[held.visibility] === null) return 'it carries an amount for a side it says it could not read';
    const key = `${held.visibility}:${held.token}`;
    if (seen.has(key)) return 'it names one token twice on one side';
    seen.add(key);
  }
  return null;
}

/** One rule for the wallet that builds an answer and the page that reads one. An answer with no address holds none at all. */
export function whyNotAddressesAndBalances(shown: unknown, isAddressLeftOut = false): string | null {
  if (!isObject(shown)) return 'it is not an answer';
  const why = !isAddressLeftOut
    ? whyNotTheAddress(shown['addresses'])
    : 'addresses' in shown
      ? 'it carries an address that was not asked for'
      : null;
  return why ?? whyNotTheBalances(shown['read'], shown['balances']);
}

const isWithAddress = (shown: BalancesShown): shown is AddressesAndBalancesShown => 'addresses' in shown;

/** A copy of the balances and of nothing beside them. */
const balancesOf = ({ balances, read }: BalancesShown): BalancesShown =>
  Object.freeze({
    balances: Object.freeze(
      balances.map(({ token, amount, visibility }) => Object.freeze({ token, amount, visibility }))
    ),
    read: Object.freeze({ private: read.private, public: read.public })
  });

/**
 * The answer that a person's press sends, and the only thing that builds one.
 *
 * @param shown The very value the screen listed, with an address exactly where the page asked for one.
 * @throws AddressesAndBalancesRefused when it is not whole, or is not what was asked for
 */
export function addressesAndBalancesAnswerFor(
  request: AddressesAndBalancesRequest,
  shown: BalancesShown | AddressesAndBalancesShown,
  at: number
): AddressesAndBalances {
  if (!usableOrigin(request.requester.origin)) {
    throw new AddressesAndBalancesRefused('This wallet could not tell who asked, so nothing has been shown to them.');
  }
  const why = whyNotAddressesAndBalances(shown, request.withoutAddress === true);
  if (why !== null) {
    throw new AddressesAndBalancesRefused(
      `What this wallet read is not whole (${why}), so nothing has been shown to them.`
    );
  }
  return Object.freeze({
    schema: ADDRESSES_AND_BALANCES_SCHEMA,
    origin: request.requester.origin,
    nonce: request.nonce,
    at,
    ...(isWithAddress(shown) ? { addresses: Object.freeze({ private: shown.addresses.private }) } : {}),
    ...balancesOf(shown)
  });
}

type Read<Shown> =
  | { readonly ok: true; readonly shown: Shown; readonly at: number }
  | {
      readonly ok: false;
      readonly code: 'not-an-answer' | 'origin-mismatch' | 'nonce-mismatch';
      readonly says: string;
    };

export type AddressesAndBalancesRead = Read<AddressesAndBalancesShown>;
export type BalancesRead = Read<BalancesShown>;

/** What a page asked, which an answer is held to: where the page is, and the number it chose. */
interface Expecting {
  readonly atOrigin: string;
  readonly expectingNonce: string;
}

const isShown = (body: unknown, isAddressLeftOut: boolean): body is BalancesShown & { readonly at: number } =>
  whyNotAddressesAndBalances(body, isAddressLeftOut) === null && isObject(body) && Number.isSafeInteger(body['at']);

function readAnswer(message: unknown, expecting: Expecting, isAddressLeftOut: boolean): BalancesRead {
  if (!isObject(message) || message['schema'] !== ADDRESSES_AND_BALANCES_SCHEMA) {
    return { ok: false, code: 'not-an-answer', says: "that is not a wallet's addresses and balances." };
  }
  if (message['origin'] !== expecting.atOrigin) {
    return {
      ok: false,
      code: 'origin-mismatch',
      says: `this was shown to ${String(message['origin'])} and arrived at ${expecting.atOrigin}. It is refused.`
    };
  }
  if (message['nonce'] !== expecting.expectingNonce) {
    return { ok: false, code: 'nonce-mismatch', says: 'this answers a different request from the one that was sent.' };
  }
  if (!isShown(message, isAddressLeftOut)) {
    const why = whyNotAddressesAndBalances(message, isAddressLeftOut) ?? 'it carries no moment';
    return { ok: false, code: 'not-an-answer', says: `this answer cannot be read: ${why}.` };
  }
  return { ok: true, at: message.at, shown: message };
}

/** Reads the answer to an ask for the private address and the balances. One that carries any other address is not an answer. */
export function readAddressesAndBalancesAnswer(message: unknown, expecting: Expecting): AddressesAndBalancesRead {
  const answer = readAnswer(message, expecting, false);
  if (answer.ok === false) return answer;
  /* The address was read above; an answer without one is no answer to this ask. */
  if (!isWithAddress(answer.shown))
    return { ok: false, code: 'not-an-answer', says: 'this answer carries no address.' };
  const { addresses } = answer.shown;
  return { ...answer, shown: { addresses: { private: addresses.private }, ...balancesOf(answer.shown) } };
}

/** Reads the answer to an ask for the balances alone. One that carries an address is not an answer. */
export function readBalancesAnswer(message: unknown, expecting: Expecting): BalancesRead {
  const answer = readAnswer(message, expecting, true);
  return answer.ok ? { ...answer, shown: balancesOf(answer.shown) } : answer;
}
