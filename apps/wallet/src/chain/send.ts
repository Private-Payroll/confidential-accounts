/** One payment from this wallet, driven through a handed-in facade: read back, confirmed, proved, written down, sent, watched. */
import type { WalletFacade } from '@midnightntwrk/wallet-sdk';
import { MidnightBech32m, UnshieldedAddress } from '@midnightntwrk/wallet-sdk-address-format';
import type { SignSegment } from '@midnightntwrk/wallet-sdk-facade';
import type { PayeeAddress } from 'midnight-identity';
import { payeeAddress } from 'midnight-identity';
import type { NetworkName } from 'midnight-identity/network';
import { assets, NIGHT, parseAmount } from 'vaults-core/core/assets.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';

import { describeFailure } from '../lib/failure-text.js';
import type { SendRecords, SendRefusal } from './pending.js';
import type { ChainReader } from './seen-on-the-chain.js';
import { feeFromRecipe, unshieldedStarsTo, unsignedUnshieldedInputs } from './send-recipe.js';
import {
  authorisedAndProven,
  balancedAndConfirmed,
  sendRun,
  SUBMIT_QUIET_MS,
  submittedAndWatched
} from './send-steps.js';

export { feeFromRecipe, SUBMIT_QUIET_MS, unshieldedStarsTo, unsignedUnshieldedInputs };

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
        'this is one half of a shielded address — a single key. Paying somebody ' +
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
  starting: 'Reading what this wallet holds — nothing is being sent.',
  balancing: 'Choosing coins and computing the fee — nothing is being sent.',
  signing: 'Authorising the coins this payment spends — nothing is being sent yet.',
  proving:
    'Building the proof. This can take minutes on a real chain, and the ' +
    'clock above is this wallet’s own — the screen is working, not stuck.',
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
  /** The network accepted it. The one state allowed a cheerful sentence. */
  | { readonly name: 'sent'; readonly txId: string; readonly facts: SendFacts }
  /** Submitted and answered: it failed on the chain, no block holds it, or it was refused at the door. */
  | {
      readonly name: 'failed';
      readonly message: string;
      readonly details?: string;
      readonly identifiers: readonly string[];
      readonly facts: SendFacts;
    }
  /** Submitted with no answer yet: the chain is watched by identifier until it answers or the deadline passes. */
  | {
      readonly name: 'unknown';
      readonly identifiers: readonly string[];
      readonly message: string;
      /** The network took it and the chain has not shown it yet; the screen has the words. */
      readonly code?: 'final';
      readonly details?: string;
      readonly facts: SendFacts;
      readonly stillWaiting: true;
    }
  /** Past its deadline the chain had not shown it: neither sent nor failed. */
  | { readonly name: 'unconfirmed'; readonly identifiers: readonly string[]; readonly facts: SendFacts };

/* -------------------------------------------------------------- the doors */

/** Everything the engine needs handed in: a rehearsal and a live network hand in different doors, the engine the same. */
export interface SendDoors {
  /** A STARTED facade over the paying wallet. */
  readonly facade: () => Promise<WalletFacade>;
  /** Signs each unshielded input this wallet spends, through `signRecipe`; derived per call. */
  readonly signSegment: () => SignSegment;
  /** The paying wallet's own unshielded address in hex, which tells change from payment in the read-back. */
  readonly ownUnshieldedHex: string;
  /** How long a silent submission is given before the person is told no answer came; `SUBMIT_QUIET_MS` when absent. */
  readonly submitQuietMs?: number;
  /** The payment's record: looked at when Send is pressed, written before it is submitted, settled with its outcome. */
  readonly pending: SendRecords;
  /** The chain, asked beside the submission; absent, only the home screen watches the written record. */
  readonly chain?: ChainReader;
  /** The transaction's time to live; one hour when absent. */
  readonly ttlMs?: number;
  /** How often the unknown middle re-asks the chain. */
  readonly watchEveryMs?: number;
}

export interface SendController {
  /** Valid in `confirm` only: proceed to prove and submit. */
  readonly confirm: () => void;
  /** Valid in `confirm` only: release the booked coins and stop. */
  readonly cancel: () => void;
  /** Stops the reporting when the screen is left; a submission on its way cannot be recalled. */
  readonly detach: () => void;
}

/** One send, driven start to finish: states arrive through `onState`, and the handle carries confirm, cancel and detach. */
export function startSend(doors: SendDoors, plan: SendPlan, onState: (state: SendState) => void): SendController {
  const run = sendRun(onState);
  const { tell, leaveStages } = run;
  void (async (): Promise<void> => {
    /* No state is reported before startSend returns, so the caller holds the handle before the first callback. */
    await Promise.resolve();
    try {
      const confirmed = await balancedAndConfirmed(run, doors, plan);
      if (confirmed === null) return;
      const proven = await authorisedAndProven(run, doors, confirmed);
      if (proven === null) return;
      await submittedAndWatched(run, doors, confirmed, proven);
    } catch (e) {
      /* Any failure before the middle: nothing signed, proved or sent. */
      leaveStages();
      tell({
        name: 'refused',
        message: `${describeFailure(e)}. Nothing was sent and no money moved.`
      });
    } finally {
      leaveStages();
    }
  })();

  return {
    confirm: () => run.decideAs('confirm'),
    cancel: () => run.decideAs('cancel'),
    /* Detaching silences this engine only: the written record is still settled by the home screen. */
    detach: run.detach
  };
}
