/** One payment as it is asked for and told: its recipient and amount read, what the person confirms, and how it stands. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import type { SignSegment } from '@midnightntwrk/wallet-sdk-facade';
import type { PayeeAddress } from 'midnight-identity';
import { payeeAddress } from 'midnight-identity';
import type { NetworkName } from 'midnight-identity/network';
import { assets, NIGHT, parseAmount } from 'vaults-core/core/assets.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import type { ChoosesCoins } from './coins-in-hand.js';
import type { RunningWallet } from './running-wallet.js';
import type { ChainReader } from './seen-on-the-chain.js';
import type { SendRecords, SendRefusal } from './send-record.js';

/* ---------------------------------------------------------------- the plan */

export type RecipientFailure =
  'empty' | 'not-an-address' | 'wrong-network' | 'dust-address' | 'half-an-address' | 'unpayable-kind';

export class RecipientError extends Error {
  readonly code: RecipientFailure;
  constructor(code: RecipientFailure, message: string) {
    super(message);
    this.name = 'RecipientError';
    this.code = code;
  }
}

/**
 * Who is being paid, as one parsed value that knows its kind of address. The unshielded kind keeps its hex form,
 * which is how the ledger writes owners, so the confirmation can read the recipient back out of the recipe.
 */
export type Recipient =
  | { readonly kind: 'shielded'; readonly address: PayeeAddress }
  | { readonly kind: 'unshielded'; readonly bech32: string; readonly hex: string };

export const recipientBech32 = (recipient: Recipient): string =>
  recipient.kind === 'shielded' ? recipient.address.bech32 : recipient.bech32;

/**
 * A recipient typed by a person, parsed and checked by the address format's own checksum, kind and network checks.
 *
 * @throws {RecipientError} Naming why the text is not an address this wallet can pay.
 */
export function parseRecipient(raw: string, network: NetworkName): Recipient {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    throw new RecipientError('empty', 'a recipient is needed, and this is empty.');
  }
  let parsed: MidnightBech32m;
  try {
    parsed = MidnightBech32m.parse(trimmed);
  } catch (e) {
    throw new RecipientError(
      'not-an-address',
      `"${trimmed}" is not a Midnight address: ${messageOf(e)}. An address ` +
        'carries its own checksum, so a single mistyped character fails here rather ' +
        'than paying a stranger.'
    );
  }
  switch (parsed.type) {
    case 'shield-addr':
      /* The one door every shielded address enters by, both key halves from one decode. */
      return { kind: 'shielded', address: payeeAddress(trimmed, network) };
    case 'addr': {
      if (String(parsed.network) !== network) {
        throw new RecipientError(
          'wrong-network',
          `this is an unshielded address for "${String(parsed.network)}", and this ` +
            `wallet pays on ${network}. The same person has a different address here.`
        );
      }
      const address = parsed.decode(UnshieldedAddress, network);
      return { kind: 'unshielded', bech32: parsed.asString(), hex: address.hexString };
    }
    case 'dust':
      throw new RecipientError(
        'dust-address',
        'this is a DUST address. DUST is the fee token: it grows from registered ' +
          'NIGHT and cannot be paid directly, so nothing can be sent to this address.'
      );
    case 'shield-cpk':
    case 'shield-epk':
      throw new RecipientError(
        'half-an-address',
        'this is one half of a shielded address: a single key. Paying somebody ' +
          'needs both halves in one string, the kind that starts mn_shield-addr.'
      );
    default:
      throw new RecipientError(
        'unpayable-kind',
        `this is a "${parsed.type}" value, not an address this wallet can pay.`
      );
  }
}

export type AmountFailure = 'empty' | 'not-a-number' | 'two-ways' | 'too-small' | 'zero' | 'negative';

interface AmountReadings {
  readonly small: string;
  readonly large: string;
}

/** An amount that is refused; the screen has the words for each code. */
export class AmountError extends Error {
  readonly code: AmountFailure;
  /** What to type for each meaning, where there are two plain ones. */
  readonly readings: AmountReadings | undefined;
  constructor(code: AmountFailure, options: ErrorOptions & { readonly readings?: AmountReadings } = {}) {
    super(`The amount is refused: ${code}.`, options);
    this.name = 'AmountError';
    this.code = code;
    this.readings = options.readings;
  }
}

/** Digits with a mark that some write for a decimal and others between thousands, or with more than one dot. */
const TWO_WAYS = /^\d[\d\s.,'’_·٫٬]*$/u;

/** One thousand to many, and one to others. The wallet never shows a last 0, so nothing it shows is refused by it. */
const THOUSANDS_BY_A_DOT = /^(?<whole>[1-9]\d{0,2})\.(?<rest>\d{2}0)$/u;

function whyNotAnAmount(text: string): AmountFailure {
  if (text === '') return 'empty';
  if (/^-[\d.]+$/u.test(text)) return 'negative';
  if (/^\d+\.\d+$/u.test(text)) return 'too-small';
  return TWO_WAYS.test(text) && !/^\d+\.$/u.test(text) ? 'two-ways' : 'not-a-number';
}

/**
 * NIGHT as typed, in STARs exactly, by the one reader of amounts: every comma is refused and nothing is rounded.
 *
 * @throws {AmountError} Naming why the text is not an amount.
 */
export function starsFromNight(text: string): bigint {
  const trimmed = text.trim();
  const { whole, rest } = THOUSANDS_BY_A_DOT.exec(trimmed)?.groups ?? {};
  if (whole !== undefined && rest !== undefined)
    throw new AmountError('two-ways', {
      readings: { small: String(Number(trimmed)), large: `${whole}${rest}` }
    });
  const plain = trimmed.replace(/^\.(?=\d)/u, '0.').replace(/(\.\d{6})0+$/u, '$1');
  let stars: bigint;
  try {
    stars = parseAmount(plain, assets.require(NIGHT));
  } catch (cause) {
    throw new AmountError(whyNotAnAmount(trimmed), { cause });
  }
  if (stars === 0n) throw new AmountError('zero');
  return stars;
}

export interface SendPlan {
  readonly recipient: Recipient;
  readonly stars: bigint;
}

/* ------------------------------------------------------------- the states */

export type SendStage = 'starting' | 'balancing' | 'signing' | 'proving' | 'submitting';

/** What each stage should say while it runs. */
export const STAGE_WORDS: Record<SendStage, string> = {
  starting: 'Reading what this wallet holds. Nothing is being sent.',
  balancing: 'Choosing coins and computing the fee. Nothing is being sent.',
  signing: 'Authorising the coins this payment spends. Nothing is being sent yet.',
  proving:
    'Building the proof. This can take minutes on a real chain, and the ' +
    'clock above is this wallet’s own: the screen is working, not stuck.',
  submitting: 'Handing the transaction to the network.'
};

/**
 * What the person is asked to agree to, read back from the balanced recipe wherever it can be read; a shielded
 * output cannot, so `readBack` says which numbers are the builder's input restated.
 */
export interface SendFacts {
  readonly kind: 'shielded' | 'unshielded';
  readonly recipientBech32: string;
  /** STARs to the recipient: summed from the recipe's outputs when unshielded, the builder's input when shielded. */
  readonly stars: bigint;
  /** Where `stars` was read from, shown on the confirmation as a claim of that strength. */
  readonly readBack: 'transaction' | 'builder-input';
  /** The fee, in SPECKs, summed from the recipe's own dust spends. */
  readonly feeSpecks: bigint;
  /** The paying side's NIGHT before and after, in STARs. */
  readonly nightBefore: bigint;
  readonly nightAfter: bigint;
  /** DUST before and after the fee, in SPECKs, at the moment of balancing. */
  readonly dustBefore: bigint;
  readonly dustAfter: bigint;
}

export type SendState =
  /** A stage in flight, re-emitted every second on the engine's own clock so a screen is never still. */
  | { readonly name: 'working'; readonly stage: SendStage; readonly forMs: number }
  /** The balanced recipe exists and nothing is signed, proved or sent: waiting for the person. */
  | { readonly name: 'confirm'; readonly facts: SendFacts }
  /** Stopped by the person before anything moved; the booked coins were released. */
  | { readonly name: 'cancelled' }
  /** Stopped before anything moved; the screen has the words for a `code`, and `details` is the failure as it came. */
  | { readonly name: 'refused'; readonly message: string; readonly code?: SendRefusal; readonly details?: string }
  /** It went through; `unseen` where the network called it final and has not shown yet how it ended. */
  | { readonly name: 'sent'; readonly txId: string; readonly unseen?: true; readonly facts: SendFacts }
  /** Submitted and answered: it failed on the chain, no block holds it, or it was refused at the door. */
  | {
      readonly name: 'failed';
      readonly message: string;
      /** Only the node refused it, so it may still land. */
      readonly atTheDoor?: true;
      readonly details?: string;
      readonly identifiers: readonly string[];
      readonly facts: SendFacts;
    }
  /** Submitted with no answer yet: the chain is watched by identifier until it answers or the deadline passes. */
  | {
      readonly name: 'unknown';
      readonly identifiers: readonly string[];
      readonly message: string;
      readonly details?: string;
      readonly facts: SendFacts;
      readonly stillWaiting: true;
    }
  /** `never`: past its deadline the chain does not hold it, and its fee is unspent. Else the chain does not show how it ended. */
  | {
      readonly name: 'never' | 'unconfirmed';
      readonly identifiers: readonly string[];
      /** DUST of its fee has been spent, so it may well have gone through. */
      readonly feeGone?: true;
      readonly facts: SendFacts;
    };

/**
 * What is said of a payment handed over with no answer: whether the network took it in and let go of it, and whether its
 * money shows here again.
 */
export const notKnownWords = ({ letGo, back }: { readonly letGo: boolean; readonly back: boolean }): string =>
  (letGo
    ? 'The network took this payment in and then let go of it, but it may still go through. '
    : 'This payment was handed to the network, but no answer came back. ') +
  'Whether the money moved is not known yet. ' +
  (back
    ? 'The money shows in this wallet again for now, and leaves it if the payment goes through. '
    : 'The money for this payment stays held in this wallet until the answer is known, so your balance may ' +
      'leave it out for now. ') +
  'Do not send it again. The wallet checks while it is open and shows the result on the home screen.';

/* -------------------------------------------------------------- the doors */

/** Everything the engine needs handed in: a rehearsal and a live network hand in different doors, the engine the same. */
export interface SendDoors {
  /** A STARTED facade over the paying wallet, once it can pay. */
  readonly facade: () => Promise<WalletFacade>;
  /** Signs each unshielded input this wallet spends, through `signRecipe`; derived per call. */
  readonly signSegment: () => SignSegment;
  /** How long a silent submission is given before the person is told no answer came; `SUBMIT_QUIET_MS` when absent. */
  readonly submitQuietMs?: number;
  /** Chooses the payment's coins, held under whoever runs the wallet. */
  readonly inHand: ChoosesCoins;
  /** Saves the wallet with this payment in it, just before it is submitted. */
  readonly saveNow?: () => Promise<boolean>;
  /** Called when the node refuses the payment, with the DUST it spent. */
  readonly refused?: RunningWallet['refused'];
  /** The payment's record: looked at when Send is pressed, written before it is submitted, settled with its outcome. */
  readonly pending: SendRecords;
  /** The chain, asked beside the submission. */
  readonly chain: ChainReader;
  /** The wallet's last passes over its DUST; absent, whether the fee was spent is never known. */
  readonly dustReadings?: RunningWallet['dustReadings'];
  /** The transaction's time to live; one hour when absent. */
  readonly ttlMs?: number;
  /** How often the unknown middle re-asks the chain. */
  readonly watchEveryMs?: number;
}

export interface SendController {
  /** Valid in `confirm` only: proceed to prove and submit. */
  readonly confirm: () => void;
  /** Stops a payment that has not been confirmed, and gives its coins back. */
  readonly cancel: () => void;
  /** Stops the reporting when the screen is left; a submission on its way cannot be recalled. */
  readonly detach: () => void;
}
