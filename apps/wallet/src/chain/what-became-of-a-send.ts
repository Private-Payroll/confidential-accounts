/**
 * What became of a payment that left this wallet, read from the wallet that runs, the chain, and the DUST its fee would have
 * spent. What the wallet SDK concludes by this device's clock alone is never an answer.
 */
import type { WalletEntry, WalletFacade } from '@midnightntwrk/wallet-sdk-facade';
import { firstValueFrom } from 'rxjs';
import { canNoLongerLand } from 'vaults-core/midnight/intent-lifetime.js';
import type { DustPass } from 'vaults-core/midnight/projections-dust-wallet.js';

import { answerFor, type ChainAnswer, type ChainBlock, type ChainReader, ownPartOf } from './seen-on-the-chain.js';
import type { PendingOutcome, SendAsked } from './send-record.js';

/**
 * How long past the payment's deadline, by the chain's own time, the DUST is still read before the payment is told as
 * not known.
 */
const DUST_IS_READ_FOR_MS = 7 * 60_000;

/** The wallet that paid, as far as it is read here. */
export interface PayingWallet {
  readonly facade: Pick<WalletFacade, 'state' | 'getAllFromTxHistory'>;
  /** Its last whole passes over the DUST, oldest first. */
  readonly dustReadings: () => readonly DustPass[];
}

const REFUSED_BY_THE_CHAIN =
  'The network refused this payment, so the money was not sent. The network fee may still have been used. ' +
  'Before you send it again, check that the address and amount are right.';

/** Where a payment's money sits. A private one always sits in the part that always runs; of a public one it must be written. */
const partsOf = ({ kind, parts }: Pick<SendAsked, 'kind' | 'parts'>): readonly number[] | undefined =>
  parts !== undefined && parts.length > 0 ? parts : kind === 'shielded' ? [0] : undefined;

/** How a payment ended by what the chain shows of it, or null while it shows nothing this wallet can act on. */
export function endShownBy(answer: ChainAnswer | null, send: Pick<SendAsked, 'kind' | 'parts'>): PendingOutcome | null {
  const part = ownPartOf(answer, partsOf(send));
  if (part === 'landed') return { name: 'sent', at: Date.now() };
  return part === 'failed' ? { name: 'failed', at: Date.now(), reason: REFUSED_BY_THE_CHAIN } : null;
}

type Entry = Awaited<ReturnType<typeof stateOf>>['lifecycle'][number];
const stateOf = (facade: PayingWallet['facade']) => firstValueFrom(facade.state());

/** What the chain said of a payment, as the wallet SDK's record of it holds it. */
function toldByTheRecord({ status }: Entry): ChainAnswer | null {
  if (status._tag === 'Confirmed') return { found: true, status: 'SUCCESS' };
  if (status._tag === 'PartialSuccess') return { found: true, status: 'PARTIAL_SUCCESS', segments: status.segments };
  /* Its other reason is this device's clock. */
  if (status._tag === 'Rejected' && status.reason._tag === 'Refused') return { found: true, status: 'FAILURE' };
  return null;
}

/** An entry is proof only once the chain has shown it: one called rejected may be so by this device's clock. */
const toldByTheHistory = ({ lifecycle, status }: WalletEntry): ChainAnswer | null =>
  lifecycle.status === 'finalized' && status !== undefined ? { found: true, status } : null;

/** What the wallet itself holds of a payment: how it ended, or whether the wallet SDK is asking the chain about it now. */
async function heldBy(
  wallet: PayingWallet | null,
  send: SendAsked
): Promise<{ readonly end: PendingOutcome | null; readonly isFollowed: boolean }> {
  const { identifiers } = send;
  const nothing = { end: null, isFollowed: false };
  if (wallet === null || identifiers.length === 0) return nothing;
  const isOfThis = (one: { readonly identifiers: readonly string[] }): boolean =>
    identifiers.every((id) => one.identifiers.includes(id));
  try {
    const { lifecycle } = await stateOf(wallet.facade);
    const records = lifecycle.filter(isOfThis);
    const entries = (await wallet.facade.getAllFromTxHistory()).filter(isOfThis);
    const told = [...entries.map(toldByTheHistory), ...records.map(toldByTheRecord)];
    const end = told.map((answer) => endShownBy(answer, send)).find((one) => one !== null) ?? null;
    return { end, isFollowed: records.some(({ status }) => status._tag === 'Submitted') };
  } catch (cause) {
    console.warn('What this wallet holds of a payment could not be read, so the chain is asked.', cause);
    return nothing;
  }
}

/** What the chain says of a payment now. */
interface SaidByTheChain {
  readonly end: PendingOutcome | null;
  /** The block past its deadline that it was then asked after, where the chain holds none of it. */
  readonly notThereAt: ChainBlock | null;
  /** Whether a block applied it in part, and nobody can tell whether that part was the money. */
  readonly isUntold: boolean;
}

/** @param isFollowed Whether the wallet SDK asks about it too: it is then asked about here only once its deadline is past. */
async function askedOfTheChain(send: SendAsked, chain: ChainReader, isFollowed = false): Promise<SaidByTheChain> {
  /* The block first, so that a payment that lands in between is found and not missed. */
  const block = await chain.newestBlock().catch(() => {
    /* A block not read only leaves the deadline unjudged: what is found still tells how the payment ended. */
    return null;
  });
  const past = block !== null && canNoLongerLand(send.ttlAt, block.time) ? block : null;
  if (isFollowed && past === null) return { end: null, notThereAt: null, isUntold: false };
  const answer = await answerFor(send.identifiers, chain.status);
  const end = endShownBy(answer, send);
  return {
    end,
    notThereAt: answer?.found === false ? past : null,
    isUntold: end === null && answer?.found === true && answer.status === 'PARTIAL_SUCCESS'
  };
}

/** Whether the DUST of a payment's fee is still in the wallet, as whole passes from the payment's own block on show it. */
function feeAsRead(
  { feeSpent = [], fromBlock = '0' }: SendAsked,
  readings: readonly DustPass[],
  since: ChainBlock
): 'here' | 'gone' | 'not-read' {
  const from = BigInt(fromBlock);
  /* Read to block 0 is not read at all. */
  if (feeSpent.length === 0 || from === 0n) return 'not-read';
  /* One that ended before the payment's own block may not have known a coin the payment spends. */
  const count = readings.filter(({ lookedFrom, readTo }) => lookedFrom <= from && readTo >= from);
  if (count.some(({ unspent }) => !feeSpent.every((coin) => unspent.has(BigInt(coin))))) return 'gone';
  const past = count.filter(({ readTo }) => readTo >= BigInt(since.height));
  return new Set(past.map(({ readTo }) => readTo)).size >= 2 ? 'here' : 'not-read';
}

/** One look at a payment: how it ended, or null while that is still looked for. */
export type LookAtASend = (wallet: PayingWallet | null) => Promise<PendingOutcome | null>;

/**
 * How to look at one payment again and again: what each look needs of those before it is kept here.
 *
 * @param isEnded Whether the person was already told an end that was not the chain's: only the chain's own word is then told.
 */
export function whatBecameOf(send: SendAsked, chain: ChainReader, isEnded = false): LookAtASend {
  /** The first block past the deadline that the chain was asked after and held no such payment. */
  let past: ChainBlock | null = null;
  /** The block the chain had when DUST of the fee was first found gone. */
  let goneAt: number | null = null;
  return async (wallet) => {
    const { end, isFollowed } = await heldBy(wallet, send);
    if (end !== null) return end;
    const now = await askedOfTheChain(send, chain, isFollowed);
    if (now.end !== null || isEnded) return now.end;
    if (now.isUntold) return { name: 'unconfirmed', at: Date.now() };
    if (now.notThereAt === null) return null;
    const { height, time } = now.notThereAt;
    past ??= now.notThereAt;
    const fee = feeAsRead(send, wallet?.dustReadings() ?? [], past);
    if (fee === 'gone' || goneAt !== null) {
      /* What spent it may be this payment, so the chain is asked once more after a later block. */
      goneAt ??= height;
      return height > goneAt ? { name: 'unconfirmed', at: Date.now(), feeGone: true } : null;
    }
    if (fee === 'here') return { name: 'never', at: Date.now() };
    return time - past.time >= DUST_IS_READ_FOR_MS ? { name: 'unconfirmed', at: Date.now() } : null;
  };
}

/** What the chain holds of a payment the node refused: `none`, how it ended, `untold` where its money's part is not told. */
type HeldByTheChain = 'none' | 'untold' | PendingOutcome;

/** Asks the chain once about a payment the node refused; null when it did not answer, which never means that it holds none. */
export async function heldByTheChain(send: SendAsked, chain: ChainReader): Promise<HeldByTheChain | null> {
  const answer = await answerFor(send.identifiers, chain.status);
  if (answer === null) return null;
  return answer.found ? (endShownBy(answer, send) ?? 'untold') : 'none';
}

/**
 * The person has checked, and asks to pay the same again: the chain is asked once more.
 *
 * @returns How the payment ended where the chain shows it, `let-go` where it holds none or cannot tell, or null when it did
 *   not say.
 */
export async function lookedAtOnceMore(send: SendAsked, chain: ChainReader): Promise<PendingOutcome | null> {
  const { end, notThereAt, isUntold } = await askedOfTheChain(send, chain);
  return end ?? (notThereAt === null && !isUntold ? null : { name: 'let-go', at: Date.now() });
}
