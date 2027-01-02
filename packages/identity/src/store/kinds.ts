/** How the wallet's store describes a kind of record, and the kinds the wallet itself keeps. */
import { isWholeProfile, profilesTogether } from '../profile/together.js';
import { isFields, isNamed } from '../value-checks.js';
import { conversionThatGoes, conversionToKeep, isConversion } from './conversion-row.js';
import { piecesTogether, planIn } from './plan-of-pieces.js';

/** The two ways records leave with a wallet: beside its root to another device, or in a file that only this wallet opens. */
export type Ride = 'pairing' | 'file';

/** How a kind's rows leave this browser. */
export type Leaves =
  | {
      readonly by: Ride | 'both';
      /** What goes of a row, and `undefined` for nothing of it; left out, the whole of it goes. */
      readonly what?: (value: unknown) => unknown;
    }
  | {
      readonly by: 'never';
      /** Whether the person is told how many stay behind, since the wallet lacks them on another device. */
      readonly isMissed: boolean;
    };

/**
 * All six required fields must be written for every kind. A kind that does not say when it ends, or whether it leaves
 * the browser, does not compile.
 */
export interface Kind {
  /** Part of every row's key: renaming a kind loses its rows. A product's own kinds begin with its name and a slash. */
  readonly name: string;
  /**
   * What its rows are written as. Raised only when an older wallet must not write over them; an older row is still handed to
   * whoever reads it, so what was added since is read there as absent.
   */
  readonly version: number;
  /** `clear` is readable by anybody holding the device: never a secret, an amount or a payee. */
  readonly kept: 'clear' | 'sealed' | 'sealed-by-its-owner';
  /** Whether it is held in memory for screens to read as they draw. */
  readonly drawn: boolean;
  /** What a forget does: removes its rows, keeps each until the day it carries, or keeps them until the wallet is back. */
  readonly atForget: 'goes' | 'until-its-day' | 'stays';
  /** Whether its rows go with the wallet to another browser, and what of each. */
  readonly leaves: Leaves;
  /** Whether a value can be read; one that cannot neither leaves nor is taken from elsewhere. Left out, any value can. */
  readonly isReadable?: (value: unknown) => boolean;
  /** The value to keep when a row arrives where one is; left out, what is here stays. */
  readonly meet?: (here: unknown, coming: unknown) => unknown;
}

type Fields = Readonly<Record<string, unknown>>;

const countOf = (mark: unknown): number =>
  isFields(mark) && typeof mark.counter === 'number' && Number.isSafeInteger(mark.counter) ? mark.counter : -1;

/** The newer of two marks of one person's saved keys; that a copy was sealed under the newer key is never taken back. */
function higherMark(here: unknown, coming: unknown): unknown {
  const newer = countOf(coming) > countOf(here) ? coming : here;
  const other = newer === here ? coming : here;
  if (!isFields(newer) || !isFields(other) || other.under !== 2 || newer.under === 2) return newer;
  return countOf(newer) > countOf(other) || newer.digest === other.digest ? { ...newer, under: 2 } : newer;
}

const accountNames = ({ accounts }: Fields): Fields =>
  Object.fromEntries(Object.entries(isFields(accounts) ? accounts : {}).filter(([, name]) => isNamed(name)));

/** Two rows of names become one, name by name: each that is here stays, and only one that is missing is taken. */
function namesTogether(here: unknown, coming: unknown): unknown {
  if (!isFields(coming)) return here;
  if (!isFields(here)) return coming;
  const [ours, theirs] = [accountNames(here), accountNames(coming)];
  const takesWallet = !isNamed(here.wallet) && isNamed(coming.wallet);
  if (!takesWallet && Object.keys(theirs).every((account) => Object.hasOwn(ours, account))) return here;
  return { ...here, ...(takesWallet && { wallet: coming.wallet }), accounts: { ...theirs, ...ours } };
}

/** The names alone: which subwallet was used last is this browser's own. */
function namesThatGo(value: unknown): unknown {
  if (!isFields(value)) return undefined;
  const accounts = accountNames(value);
  const wallet = isNamed(value.wallet) ? value.wallet : null;
  return wallet === null && Object.keys(accounts).length === 0 ? undefined : { wallet, accounts };
}

/**
 * Whether a record of a payment can be read. One that cannot could be about any payment, so it is counted and never
 * ignored.
 */
const isSend = (value: unknown): boolean =>
  isFields(value) &&
  (value.outcome === null || (isFields(value.outcome) && typeof value.outcome.name === 'string')) &&
  typeof value.understood === 'boolean';

/**
 * A payment goes to another device when its end is not known, whatever the clock says, or the person was not yet told
 * of it. It may have landed or still land, so that device must know before the same payment is made again.
 */
function sendThatGoes(value: unknown): unknown {
  if (!isFields(value)) return undefined;
  const { outcome, understood } = value;
  if (!isFields(outcome) || outcome.name === 'unconfirmed') return value;
  const { name, unseen, overrules, atTheDoor } = outcome;
  /* One that paid an earlier one again goes too, or the other device's card for the earlier one offers to pay it again. */
  const isMadeAgain = Array.isArray(value.again) && value.again.length > 0 && name === 'sent';
  if (isMadeAgain) return value;
  /* The node alone refused it, and a dishonest node can pass on what it says it refused. */
  if (name === 'failed' && atTheDoor === true) return value;
  const isOver = name === 'failed' || (name === 'sent' && unseen !== true && overrules !== true);
  return isOver || understood === true ? undefined : value;
}

/** Kinds that belong to this browser alone, or are of no use in another. */
const NEVER = { by: 'never', isMissed: false } as const;

/** The wallet's own kinds. One is never taken out while a browser may still hold a row of it. */
export const WalletKinds = {
  /** What the person calls the wallet and its subwallets, and which was used last. */
  names: {
    name: 'names',
    version: 1,
    kept: 'clear',
    drawn: true,
    atForget: 'goes',
    meet: namesTogether,
    leaves: { by: 'both', what: namesThatGo }
  },
  /** What moves at each sign-in of a passkey: its counter, that it has signed, and whether a copy of it exists. */
  passkeyUse: { name: 'passkey-use', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: NEVER },
  /** Where the pieces are. */
  pieces: {
    name: 'pieces',
    version: 1,
    kept: 'clear',
    drawn: true,
    atForget: 'goes',
    isReadable: (value) => planIn(value) !== null,
    meet: piecesTogether,
    leaves: { by: 'both' }
  },
  /** When the person showed that they have the wallet's words. Never a word of them. */
  words: { name: 'words', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: { by: 'pairing' } },
  /** When recovery pieces brought the wallet to this browser. */
  piecesUsed: {
    name: 'pieces-used',
    version: 1,
    kept: 'clear',
    drawn: true,
    atForget: 'goes',
    leaves: { by: 'pairing' }
  },
  /** When the person was told, where they receive, that the wallet has no way back. */
  toldNoWayBack: { name: 'told-no-way-back', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: NEVER },
  /** When a file of the wallet's records was last offered for saving: whether it was kept is never known. */
  recordsOffered: { name: 'records-offered', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: NEVER },
  /** The terms this browser's person has seen. */
  terms: { name: 'terms', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: NEVER },
  /** Which wallet last answered a page's sign-in. */
  signedInTo: { name: 'signed-in-to', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: NEVER },
  /** Which wallet the person picked for a page. */
  pickedFor: { name: 'picked-for', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: NEVER },
  /** The wallet that was open last. */
  openLast: { name: 'open-last', version: 1, kept: 'clear', drawn: true, atForget: 'goes', leaves: NEVER },
  /** The person's own details. */
  profile: {
    name: 'profile',
    version: 1,
    kept: 'sealed',
    drawn: false,
    atForget: 'goes',
    isReadable: isWholeProfile,
    meet: profilesTogether,
    leaves: { by: 'both' }
  },
  /** Payments on their way. */
  sends: {
    name: 'sends',
    version: 2,
    kept: 'sealed',
    drawn: true,
    atForget: 'until-its-day',
    isReadable: isSend,
    leaves: { by: 'pairing', what: sendThatGoes }
  },
  /**
   * One conversion for each direction and token: one that may still land, or the last that ended. Without it the same
   * one could be made again, so forgetting the wallet keeps it, and one that may still land goes where the wallet goes.
   */
  conversions: {
    name: 'conversions',
    version: 1,
    kept: 'sealed',
    drawn: true,
    atForget: 'stays',
    isReadable: isConversion,
    meet: conversionToKeep,
    leaves: { by: 'both', what: conversionThatGoes }
  },
  /**
   * Marks the newest copy of a person's saved keys this wallet has seen. A file never brings one in, because a mark set
   * too high would shut the person out of their own keys.
   */
  marks: {
    name: 'marks',
    version: 1,
    kept: 'sealed',
    drawn: true,
    atForget: 'goes',
    meet: higherMark,
    leaves: { by: 'pairing' }
  }
} as const satisfies Record<string, Kind>;
