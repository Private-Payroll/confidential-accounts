/** What the wallet's window says of a conversion: before it is approved, before it is sent, and once it is over. */
import {
  CONVERSION_STATES,
  type ConversionState,
  type ConversionStop
} from 'midnight-identity/profile/act-intents-converter';
import type { ActEnded } from 'midnight-identity/profile/channel';
import type { ActIntent } from 'midnight-identity/profile/request';
import { figureOf, NIGHT } from 'vaults-core/core/assets.js';
import { tokensListedOn, VERIFIED_SAYS } from 'vaults-core/core/converter-tokens.js';
import { languagesFrom, type MoreMessages } from 'vaults-ui';

import { dustFromSpecks, nightFromStars } from '../../chain/amount.js';
import { smallestUnits } from '../../chain/shielded-tokens.js';
import { NETWORK } from '../../config.js';
import type { OwnWords, Said, ShownLine, Words } from '../definition.js';
import * as parts from '../in-its-own-words.js';
import type { ConversionEnd } from './converted-here.js';

export type Direction = 'wrap' | 'unwrap';

/** What one conversion moves. */
export interface Moved {
  readonly token: string;
  readonly amount: bigint;
}

/** What the page asked for, read from its ask. */
export interface Asked extends Moved {
  readonly payment: string;
  /** It is only asked what became of it. */
  readonly isLook: boolean;
}

export const askedIn = ({ fields }: ActIntent): Asked => ({
  token: fields['token'] ?? '',
  amount: BigInt(fields['amount'] ?? 0),
  payment: fields['payment'] ?? '',
  isLook: fields['lookAgain'] === 'yes'
});

const FILES = import.meta.glob('../../locales/conversion/*.json', { eager: true, import: 'default' });
/** The sentences of this folder, by language. They come with this file, which nobody loads who converts nothing. */
export const SENTENCES: MoreMessages = Object.fromEntries(
  languagesFrom(FILES).map(({ tag, messages }) => [tag, messages])
);

type Values = NonNullable<Words['values']>;
const words = (key: string, values?: Values): Words => ({
  key: `act.convert.${key}`,
  ...(values === undefined ? {} : { values })
});

/** How a token is described to a person: by its name on our list, or as one we do not know. */
interface Told {
  readonly symbol: string;
  readonly figure: string;
  readonly token: Words;
}

function toldOf({ token, amount }: Moved): Told | null {
  if (token === NIGHT) return { symbol: 'NIGHT', figure: nightFromStars(amount), token: words('shown.token-night') };
  const listed = tokensListedOn(NETWORK).find((one) => one.token === token);
  if (listed === undefined) return null;
  const { name, symbol, decimals, verified } = listed;
  const values = { name, symbol, token };
  return {
    symbol,
    figure: figureOf(amount, decimals),
    token:
      verified === undefined
        ? words('shown.token-listed', values)
        : words('shown.token-verified', { ...values, issuer: verified.issuer, says: VERIFIED_SAYS })
  };
}

/** The same sentence for a token with a name and for one without. */
const either = (known: Told | null, key: string, amount: bigint): Words =>
  known === null
    ? words(`${key}-unlisted`, { amount: smallestUnits(amount) })
    : words(key, { amount: known.figure, symbol: known.symbol });

/** What is put in, what is got for it, and of which token. */
function whatMoves(direction: Direction, moved: Moved): readonly Words[] {
  const known = toldOf(moved);
  return [
    either(known, `shown.puts-in-${direction}`, moved.amount),
    either(known, `shown.gets-${direction}`, moved.amount),
    known?.token ?? words('shown.token-unlisted', { token: moved.token })
  ];
}

/**
 * What is shown before the passkey. The account's address can be read only once the wallet is open, so here the account
 * is the one picked below.
 */
function linesBefore(direction: Direction, asked: Asked): readonly Words[] {
  if (asked.isLook) {
    const known = toldOf(asked);
    const token = known?.token ?? words('shown.token-unlisted', { token: asked.token });
    return [either(known, `shown.payment-${direction}`, asked.amount), token, words('shown.look-sends-nothing')];
  }
  return [
    words(`shown.receives-${direction}`),
    ...whatMoves(direction, asked),
    words('shown.everyone-sees'),
    words('shown.begun-before')
  ];
}

/** What is about to be sent, all of it read from the conversion that is kept. */
export interface AboutToSend extends Moved {
  readonly direction: Direction;
  readonly origin: string;
  readonly account: string;
  readonly address: string;
  readonly fee: bigint;
  /** Whether it goes on from an account other than the one picked. */
  readonly isFromAnother: boolean;
  /** What was found of an earlier one of the same token. */
  readonly earlier: Words | null;
  /** Whether this same payment was sent before, and may still arrive. */
  readonly wasTried: boolean;
}

/** The question before anything is sent. */
export function linesAsked(about: AboutToSend): readonly Words[] {
  const { direction, origin, account, address, fee, isFromAnother, earlier, wasTried } = about;
  return [
    ...(wasTried ? [words('asks.tried-before')] : []),
    ...(earlier === null ? [] : [earlier]),
    words('asks.asked-by', { origin }),
    words(`asks.receives-${direction}`, { account, address }),
    ...(isFromAnother ? [words('asks.from-another', { account })] : []),
    ...whatMoves(direction, about),
    words('asks.fee', { fee: dustFromSpecks(fee) }),
    words('shown.everyone-sees')
  ];
}

/** What became of the earlier payment, shown with the question about the next one. */
export const earlierEnded = (moved: Moved, became: ConversionEnd['became']): Words =>
  either(toldOf(moved), `asks.earlier-${became}`, moved.amount);

/** Every reason a run can stop, in one word: the state it ended in, or why it got no further. */
export type WhyStopped = ConversionStop | Exclude<ConversionState, 'landed'> | 'stopped' | 'not-looked';

/** Why an action stopped, as the window says it. The page reads the word itself and nothing else. */
export const whyWords = (why: WhyStopped, direction: Direction): Words => {
  const isOnOneSide = why === 'refused' || why === 'no-record';
  return words(`why.${why}${isOnOneSide ? `-${direction}` : ''}`);
};

/** NIGHT is never made private: it would stop making the DUST that pays to turn it back. */
const refusedAsNight = (direction: Direction, { token }: Moved): Said | null =>
  direction === 'wrap' && token === NIGHT
    ? { title: words('night.title'), lines: [words('night.why'), words('night.nothing-sent')] }
    : null;

/** Which account a converted amount is now in. Only the wallet's window says this; the page is never told. */
export const landedIn = (direction: Direction, account: string): Words =>
  words(`over.landed-${direction}-in`, { account });

/** The action was stopped or failed without words of its own, so the window says how the conversion stands. */
function cutShort(direction: Direction, state: ConversionState | undefined, why: ActEnded['why']): Words {
  if (state === undefined || state === 'landed') return words('why.not-looked');
  if (state !== 'not-sent') return whyWords(state, direction);
  return whyWords(why === 'stopped' || why === 'out-of-time' ? why : 'not-made', direction);
}

/** What the window says once it is over, by how the conversion stands and never by what a library said of it. */
function saidAtTheEnd(direction: Direction, moved: Moved, ended: ActEnded, says: Words | null): Said {
  const told = CONVERSION_STATES.find((state) => state === ended.outcome?.['state']);
  /* If the page was not given the end, the count is still there: something this wallet sent may yet arrive. */
  const state = told ?? (ended.unconfirmed > 0 ? 'may-still-land' : undefined);
  const known = toldOf(moved);
  const its = either(known, `shown.payment-${direction}`, moved.amount);
  /* The payment's line already names a token that has a name. A token with only an id gets a line for it. */
  const which = known === null ? [its, words('over.token', { token: moved.token })] : [its];
  if (state === 'landed')
    return {
      title: either(known, `over.landed-${direction}`, moved.amount),
      lines: [
        ended.ended === 'done' && says !== null ? says : words(`over.landed-${direction}-more`),
        ...(known === null ? which : [])
      ]
    };
  if (state === 'refused')
    return {
      title: words('over.refused'),
      lines: [either(known, `why.refused-${direction}`, moved.amount), ...(known === null ? which : [])]
    };
  const title = ended.code === 'another-open' ? 'over.another-open' : `over.${state ?? 'nothing-now'}`;
  const main = told === undefined && state !== undefined ? whyWords(state, direction) : says;
  return { title: words(title), lines: [main ?? cutShort(direction, state, ended.why), ...which] };
}

/** All that a conversion says of itself in the window, for one ask. */
export function wordsFor(direction: Direction, intent: ActIntent): OwnWords & { readonly lines: readonly ShownLine[] } {
  const asked = askedIn(intent);
  const { isLook } = asked;
  return {
    more: SENTENCES,
    parts,
    title: either(toldOf(asked), isLook ? `title.look-${direction}` : `title.${direction}`, asked.amount),
    refused: isLook ? null : refusedAsNight(direction, asked),
    checks: isLook ? [] : [words('check.only-this'), words('check.once')],
    approving: words(isLook ? 'approving-look' : 'approving'),
    paysFrom: words('pays-from'),
    running: words(`running-${isLook ? 'look' : direction}`),
    lines: linesBefore(direction, asked).map((line) => ({ ...line, from: 'action' })),
    ended: (ended, says) => saidAtTheEnd(direction, asked, ended, says)
  };
}
