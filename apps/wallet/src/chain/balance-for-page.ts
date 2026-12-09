import type { DustKeysByEpoch, SignSegment, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { InsufficientFundsError } from '@midnightntwrk/wallet-sdk/capabilities/balancer';
import { Predicate } from 'effect';
import type { LeavesTheWallet } from 'midnight-identity/profile/balance';
import type { PaymentFailure } from 'midnight-identity/profile/channel';

import { causesOf } from '../../../../src/midnight/wallet-sdk-failure.js';
import {
  carriesDustActions,
  everyCallIsThePublicDeposit,
  readThePublicDeposit
} from './a-public-deposit-read-for-itself.js';
import { carriedBy, NOT_ON_THIS_WALLETS_LEDGER, readOnThisWalletsLedger } from './carried.js';
import { fieldOf } from './fields-read-off-unknown-values.js';

/*
 * Pays the coin legs of a deposit into a company's vault: reads what leaves this wallet, then balances, signs and finishes
 * it on the press. DUST is never balanced here, and whether the vault is the company's is checked only by its service.
 */

/** The ledger objects this file reads, structurally, so a test can hand in the real ones. */
export interface LedgerForBalancing {
  Transaction: {
    deserialize(s: 'signature', p: 'proof', b: 'pre-binding' | 'binding', raw: Uint8Array): unknown;
  };
}

/** A shielded offer, reduced to what the wallet reads: who each new coin belongs to, and whether anything is spent. */
export interface ShieldedOfferLike {
  readonly inputs?: readonly unknown[];
  readonly outputs?: readonly { readonly contractAddress?: string }[];
  readonly transients?: readonly unknown[];
}

/** A public offer, reduced to whether it moves anything. */
export interface PublicOfferLike {
  readonly inputs?: readonly unknown[];
  readonly outputs?: readonly unknown[];
}

export interface UnboundTransactionLike {
  intents?: Map<
    number,
    {
      actions?: readonly unknown[];
      guaranteedUnshieldedOffer?: PublicOfferLike;
      fallibleUnshieldedOffer?: PublicOfferLike;
      dustActions?: { spends?: readonly unknown[]; registrations?: readonly unknown[] } | null;
    }
  >;
  guaranteedOffer?: ShieldedOfferLike;
  fallibleOffer?: Map<number, ShieldedOfferLike>;
  imbalances(segment: number): Map<{ tag: string; raw?: string }, bigint>;
  /** The transaction's bytes, which the facade adopts to balance it. */
  serialize(): Uint8Array;
}

/** How far one part of the wallet has read the chain, as the SDK reports it. */
export interface ReadingProgress {
  readonly isConnected: boolean;
  isStrictlyComplete(): boolean;
  /** How far the private part has applied, and the furthest it has heard of. */
  readonly appliedIndex?: bigint;
  readonly highestIndex?: bigint;
  /** The same, as the public part reports it. */
  readonly appliedId?: bigint;
  readonly highestTransactionId?: bigint;
}

/** One part of the wallet - its private coins or its public ones - reduced to its reports of reading the chain. */
export interface WalletPartForBalancing {
  readonly state: {
    subscribe(observer: {
      next: (state: { readonly progress: ReadingProgress }) => void;
      error: (e: unknown) => void;
      complete: () => void;
    }): { unsubscribe(): void };
  };
}

/**
 * The facade's own calls the wallet pays with, in the SDK's own types: `shielded` and `unshielded` hold this wallet's
 * private and public coins, and the rest pay a call's own fee and send it.
 */
export type FacadeForBalancing = Pick<
  WalletFacade,
  | 'shielded'
  | 'unshielded'
  | 'dust'
  | 'state'
  | 'adoptTransaction'
  | 'balanceUnboundTransaction'
  | 'signRecipe'
  | 'finalizeRecipe'
  | 'estimateTransactionFee'
  | 'submitTransaction'
  | 'revert'
>;

export interface BalanceDoors {
  readonly ledger: () => Promise<LedgerForBalancing>;
  /**
   * Started, and NOT necessarily done reading the chain: a wallet started on the
   * press holds no coins until it has. `payForThePage` waits for that itself.
   */
  readonly facade: () => Promise<FacadeForBalancing>;
  /** This wallet's DUST keys, for when it pays a fee from its own DUST. */
  readonly dustKeys: () => DustKeysByEpoch;
  readonly signSegment: () => SignSegment;
  /** This wallet's own public address, as the ledger writes it. Asked only for a public deposit, whose change comes back here. */
  readonly ownPublicAddress?: () => string;
  readonly now?: () => number;
  /** Each proof starting and ending, as it happens. Returns the way to stop watching. */
  readonly watchProofs?: (
    watch: (event: { readonly op: 'prove' | 'check'; readonly at: 'start' | 'end' }) => void
  ) => () => void;
  /** Stops the wallet's parts these doors started. Safe to call when nothing was started. */
  readonly stop?: () => Promise<void>;
}

/** The only token kinds this wallet ever balances for a page's private deposit. */
export const PAGE_TOKEN_KINDS = ['shielded'] as const;

/** The only token kinds this wallet ever balances for a page's public deposit. */
export const PUBLIC_DEPOSIT_TOKEN_KINDS = ['unshielded'] as const;

/** What the page's transaction asks this wallet to pay: private money for a coin, or public money as it is. */
export type PageAskPays = 'private' | 'public';

/** How long the finished transaction stays valid: long enough for the company's service to pay for it. */
export const PAGE_TTL_MS = 20 * 60_000;

export class BalanceRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BalanceRefused';
  }
}

/** The wallet could not read the chain, so it balanced nothing. */
export class ChainUnread extends BalanceRefused {
  constructor(message: string) {
    super(message);
    this.name = 'ChainUnread';
  }
}

/** What the wallet was about to add was not what the person approved, so it signed nothing. */
export class NotAsApproved extends BalanceRefused {
  constructor(message: string) {
    super(message);
    this.name = 'NotAsApproved';
  }
}

/**
 * The payment was finished and the page had already been answered, so it was
 * not handed over and what it set aside was let go.
 */
export class NotHandedOver extends BalanceRefused {
  constructor(message: string) {
    super(message);
    this.name = 'NotHandedOver';
  }
}

/**
 * How long the read may go without moving before the wallet gives up; every report that moved restarts it. Set well
 * clear of the 30 s a wallet started from nothing may take to hear its first answer.
 */
export const CHAIN_SILENCE_GIVE_UP_MS = 120_000;

export const CHAIN_WOULD_NOT_ANSWER =
  'this wallet could not reach the network to find your coins, so it paid nothing. Check your connection ' +
  'and try again; if your connection is working, the network may be unavailable, so try again later. ' +
  'Nothing has been paid.';

const CHAIN_STOPPED =
  'this wallet stopped reading the network before it had found your coins, so it paid nothing. Check your ' +
  'connection and try again. Nothing has been paid.';

export const CHAIN_WENT_QUIET =
  'this wallet stopped hearing from the network part of the way through finding your coins, so it paid ' +
  'nothing. Check your connection and try again. Nothing has been paid.';

export interface WaitingForTheChain {
  /** Called once, when the wallet has to wait for the chain before it can pay. */
  readonly onReading?: () => void;
  /** Called on every report that shows the read has moved. Never from a clock. */
  readonly onRead?: () => void;
  /** Called once the wallet has read the chain and is about to add its coins: the last moment nothing is booked. */
  readonly onBalancing?: () => void;
  /** Asked after the wait and before anything is booked: false stops here. */
  readonly stillWanted?: () => boolean;
  /** Hands the finished transaction to the page and says whether it went; `false` (the page was answered already) lets the booked coins go. */
  readonly handOver?: (finished: string) => boolean;
  readonly giveUpMs?: number;
  readonly timers?: {
    set(run: () => void, ms: number): unknown;
    clear(handle: unknown): void;
  };
}

const isTimer = (handle: unknown): handle is ReturnType<typeof setTimeout> =>
  typeof handle === 'number' || (typeof handle === 'object' && handle !== null);

const realTimers = {
  set: (run: () => void, ms: number): unknown => setTimeout(run, ms),
  clear: (handle: unknown): void => {
    if (isTimer(handle)) clearTimeout(handle);
  }
};

/**
 * Resolves once every part that will pay is connected and read to the end; refuses, nothing booked, if the chain stays
 * silent past `giveUpMs` or a part's reports end or fail. Read to the end is only what the indexer has served.
 */
export function untilItHasReadTheChain(
  parts: readonly (WalletPartForBalancing | undefined)[],
  watch: WaitingForTheChain = {}
): Promise<void> {
  const timers = watch.timers ?? realTimers;
  return new Promise<void>((resolve, reject) => {
    if (parts.length === 0 || parts.some((p) => p === undefined)) {
      reject(
        new ChainUnread(
          'this wallet could not tell whether it is up to date with the network, so it paid nothing. Try again, ' +
            'and if it happens again this wallet cannot pay this deposit. Nothing has been paid.'
        )
      );
      return;
    }
    const seen: (ReadingProgress | null)[] = parts.map(() => null);
    /* What each part last said about how far it had got, to tell a report that moved from one that did not. */
    const where: (string | null)[] = parts.map(() => null);
    const subscriptions: { unsubscribe(): void }[] = [];
    let over = false;
    let told = false;
    let silence: unknown = null;
    let everConnected = false;
    const finish = (failure?: Error): void => {
      if (over) return;
      over = true;
      if (silence !== null) timers.clear(silence);
      silence = null;
      for (const s of subscriptions) s.unsubscribe();
      if (failure) reject(failure);
      else resolve();
    };
    /* **ARMED AGAIN ON EVERY REPORT THAT MOVED, AND ONLY ON ONE.** Never cleared while the read is incomplete. */
    const armSilence = (): void => {
      if (silence !== null) timers.clear(silence);
      silence = timers.set(
        () => finish(new ChainUnread(everConnected ? CHAIN_WENT_QUIET : CHAIN_WOULD_NOT_ANSWER)),
        watch.giveUpMs ?? CHAIN_SILENCE_GIVE_UP_MS
      );
    };
    const look = (): void => {
      if (over) return;
      if (seen.every((p) => p !== null && p.isConnected && p.isStrictlyComplete())) {
        finish();
        return;
      }
      if (!told) {
        told = true;
        watch.onReading?.();
      }
    };
    const heard = (i: number, progress: ReadingProgress): void => {
      seen[i] = progress;
      if (progress.isConnected) everConnected = true;
      /* Moved means it says something new, in the part's own words: a report that repeats itself is silence. */
      const at = `${String(progress.isConnected)}|${String(progress.appliedIndex ?? progress.appliedId)}|${String(progress.highestIndex ?? progress.highestTransactionId)}`;
      const moved = at !== where[i];
      where[i] = at;
      if (!moved) {
        look();
        return;
      }
      armSilence();
      watch.onRead?.();
      look();
    };
    armSilence();
    parts.forEach((part, i) => {
      if (over) return;
      const subscription = part!.state.subscribe({
        next: (state) => {
          heard(i, state.progress);
        },
        error: () => finish(new ChainUnread(CHAIN_STOPPED)),
        complete: () => finish(new ChainUnread(CHAIN_STOPPED))
      });
      if (over) subscription.unsubscribe();
      else subscriptions.push(subscription);
    });
    look();
  });
}

/** True when the wallet SDK said the wallet does not hold enough: its tagged error, or the balancer's own, at any depth. */
const saysNotEnough = (e: unknown): boolean => {
  const thrown: unknown[] = e instanceof AggregateError ? e.errors : [e];
  return thrown.some((each) =>
    causesOf(each).some((c) => Predicate.isTagged(c, 'Wallet.InsufficientFunds') || c instanceof InsufficientFundsError)
  );
};

/** Which of four things stopped a payment the person approved, for the page that asked: only the word crosses. */
export function whyThePaymentFailed(e: unknown): PaymentFailure {
  if (e instanceof ChainUnread) return 'chain-unreadable';
  if (e instanceof NotAsApproved) return 'not-as-approved';
  if (saysNotEnough(e)) return 'not-enough';
  return 'did-not-finish';
}

export const bytesFromBase64 = (text: string): Uint8Array => {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
};

export const base64FromBytes = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

const sameAddress = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.toLowerCase().replace(/^0x/u, '') === b.toLowerCase();

const NOT_A_PROVEN_TRANSACTION =
  'what the page sent is not a proven transaction this wallet can read, so there is nothing ' +
  'to pay for. Nothing has been paid.';

const isUnboundTransaction = (value: unknown): value is UnboundTransactionLike =>
  typeof value === 'object' && value !== null;

/** A value as a transaction whose parts are read where they are there, or null where it is not an object. */
const asTransaction = (value: unknown): Partial<UnboundTransactionLike> | null =>
  typeof value === 'object' && value !== null ? value : null;

/** The one coin a private deposit creates in the vault and the one token it owes; refuses anything else. */
function readThePrivateDeposit(
  tx: UnboundTransactionLike,
  offers: readonly ShieldedOfferLike[],
  vault: string
): { leaves: LeavesTheWallet[] } {
  let coins = 0;
  for (const offer of offers) {
    if ((offer.inputs?.length ?? 0) > 0 || (offer.transients?.length ?? 0) > 0) {
      throw new BalanceRefused(
        'what the page sent already spends coins of its own, and a deposit the page builds spends ' +
          'none. Nothing has been paid.'
      );
    }
    for (const output of offer.outputs ?? []) {
      if (!sameAddress(output?.contractAddress, vault)) {
        throw new BalanceRefused(
          'what the page sent creates a coin for someone other than the vault it names, and this ' +
            'wallet would be paying for it. Nothing has been paid.'
        );
      }
      coins += 1;
    }
  }
  if (coins !== 1) {
    throw new BalanceRefused(
      `what the page sent creates ${coins} coins in the vault, and a deposit creates exactly one. ` +
        'Nothing has been paid.'
    );
  }
  const owed = new Map<string, LeavesTheWallet>();
  for (const segment of [0, ...(tx.intents?.keys() ?? [])]) {
    for (const [token, imbalance] of tx.imbalances(segment)) {
      if (imbalance >= 0n) continue;
      if (token.tag === 'dust') continue;
      if (token.tag !== 'shielded') {
        throw new BalanceRefused(
          'what the page sent needs public money from this wallet, and a deposit into a vault needs ' +
            'none. Nothing has been paid.'
        );
      }
      const key = `${token.tag}:${String(token.raw)}`;
      const before = owed.get(key);
      const amount = (before === undefined ? 0n : BigInt(before.amount)) - imbalance;
      owed.set(key, { token: String(token.raw), amount: amount.toString(), kind: token.tag });
    }
  }
  const leaves = [...owed.values()];
  if (leaves.length === 0) {
    throw new BalanceRefused(
      'what the page sent needs nothing from this wallet, so there is nothing to approve. ' + 'Nothing has been paid.'
    );
  }
  if (leaves.length !== 1) {
    throw new BalanceRefused(
      'what the page sent needs more than one kind of token, and a deposit of one coin needs one. ' +
        'Nothing has been paid.'
    );
  }
  return { leaves };
}

/**
 * Reads the transaction and says what leaves this wallet.
 * @throws BalanceRefused with a reason a person can read, when it is not a deposit this wallet pays.
 */
export function readWhatThePageAsks(
  ledger: LedgerForBalancing,
  transaction: string,
  vault: string
): { tx: UnboundTransactionLike; leaves: LeavesTheWallet[]; pays: PageAskPays } {
  let read: unknown;
  try {
    read = ledger.Transaction.deserialize('signature', 'proof', 'pre-binding', bytesFromBase64(transaction));
  } catch {
    throw new BalanceRefused(NOT_A_PROVEN_TRANSACTION);
  }
  if (!isUnboundTransaction(read)) throw new BalanceRefused(NOT_A_PROVEN_TRANSACTION);
  const tx = read;
  if (!(tx.intents instanceof Map) || tx.intents.size === 0) {
    throw new BalanceRefused(
      'what the page sent calls nothing, so there is nothing for this wallet to pay into. ' + 'Nothing has been paid.'
    );
  }
  let calls = 0;
  for (const intent of tx.intents.values()) {
    for (const action of intent.actions ?? []) {
      const address = fieldOf(action, 'address');
      if (fieldOf(action, 'entryPoint') === undefined || address === undefined) {
        throw new BalanceRefused(
          'what the page sent does something other than call a contract - it deploys one or ' +
            "changes one's rules - and this wallet only pays into a call. Nothing has been paid."
        );
      }
      if (!sameAddress(address, vault)) {
        throw new BalanceRefused(
          'what the page sent calls a contract other than the vault it names, so what you would ' +
            'be approving is not what the page says. Nothing has been paid.'
        );
      }
      calls += 1;
    }
  }
  if (calls === 0) {
    throw new BalanceRefused('what the page sent calls nothing. Nothing has been paid.');
  }
  /*
   * Where the money goes is read from the coins the transaction creates, not from what it calls: a coin the page made
   * for itself beside the deposit would be paid for from here.
   */
  for (const intent of tx.intents.values()) {
    for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
      if (offer && ((offer.inputs?.length ?? 0) > 0 || (offer.outputs?.length ?? 0) > 0)) {
        throw new BalanceRefused(
          'what the page sent moves public money, and a deposit into a vault moves none. ' + 'Nothing has been paid.'
        );
      }
    }
  }
  const offers = [tx.guaranteedOffer, ...(tx.fallibleOffer?.values() ?? [])].filter(
    (o): o is ShieldedOfferLike => o !== undefined && o !== null
  );
  /* A call to the vault's public deposit that creates no coin is read as a public deposit, and only that. */
  if (offers.length === 0 && everyCallIsThePublicDeposit(tx))
    return { tx, ...readThePublicDeposit(tx), pays: 'public' };
  return { tx, ...readThePrivateDeposit(tx, offers, vault), pays: 'private' };
}

/** Why a balance ask that pays a private deposit is refused: this wallet makes a private deposit whole, asked by intent. */
export const A_PRIVATE_DEPOSIT_IS_ASKED_BY_INTENT =
  'what the page sent is a private deposit it built itself, and this wallet pays a private deposit only when it builds it, ' +
  'proves it and signs its records itself, asked for as one action. The page asks for that action instead. Nothing has been paid.';

/**
 * What a page's balance ask pays for, as `readWhatThePageAsks` reads it, refused when it is a private deposit: the page
 * asks for the `private-deposit` action instead, never for this wallet to pay a coin the page chose.
 */
export function readWhatThePageAsksToBalance(
  ledger: LedgerForBalancing,
  transaction: string,
  vault: string
): ReturnType<typeof readWhatThePageAsks> {
  const read = readWhatThePageAsks(ledger, transaction, vault);
  if (read.pays === 'private') throw new BalanceRefused(A_PRIVATE_DEPOSIT_IS_ASKED_BY_INTENT);
  return read;
}

/**
 * Why what a public deposit's balancing added is not what was approved, or null when it is: it spends exactly the
 * approved amount of the approved token, net of change, and every public coin made comes back to `own`.
 */
export function whyThePublicBalancingIsNotWhatWasApproved(
  recipe: unknown,
  approved: LeavesTheWallet,
  own: string
): string | null {
  const base = asTransaction(carriedBy(fieldOf(recipe, 'baseTransaction')));
  if (base === null) return 'this wallet could not read what it was about to add';
  const balancing = fieldOf(recipe, 'balancingTransaction');
  if (balancing !== undefined && balancing !== null) {
    return 'this wallet was about to add more to it than this deposit';
  }
  if (
    carriesDustActions(base) ||
    (base.guaranteedOffer ?? null) !== null ||
    (base.fallibleOffer !== undefined && base.fallibleOffer !== null && base.fallibleOffer.size > 0)
  ) {
    return 'this wallet was about to add more to it than this deposit';
  }
  const net = new Map<string, bigint>();
  const bare = (a: unknown) => String(a).toLowerCase().replace(/^0x/u, '');
  for (const intent of base.intents?.values() ?? []) {
    for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
      if (offer === undefined || offer === null) continue;
      for (const input of offer.inputs ?? []) {
        const value = fieldOf(input, 'value');
        if (typeof value !== 'bigint') return 'this wallet could not read what it was about to add';
        const type = bare(fieldOf(input, 'type'));
        net.set(type, (net.get(type) ?? 0n) + value);
      }
      for (const output of offer.outputs ?? []) {
        const value = fieldOf(output, 'value');
        if (typeof value !== 'bigint') return 'this wallet could not read what it was about to add';
        if (bare(fieldOf(output, 'owner')) !== bare(own))
          return 'this wallet was about to pay public money to someone other than itself';
        const type = bare(fieldOf(output, 'type'));
        net.set(type, (net.get(type) ?? 0n) - value);
      }
    }
  }
  for (const [token, value] of net) {
    if (value === 0n) continue;
    if (token !== bare(approved.token) || value !== BigInt(approved.amount)) {
      return 'this wallet was about to spend a different public amount from the one you approved';
    }
  }
  if (net.get(bare(approved.token)) !== BigInt(approved.amount)) {
    return 'this wallet was about to spend a different public amount from the one you approved';
  }
  return null;
}

/**
 * Pays on the person's press what `readWhatThePageAsks` read, and answers the finished transaction as base64.
 * @throws BalanceRefused when it cannot pay as approved; what it booked is let go.
 */
export async function payForThePage(
  doors: BalanceDoors,
  tx: UnboundTransactionLike,
  /** What `readWhatThePageAsks` read, when it read a public deposit. Absent, only private money is paid. */
  approved?: { readonly pays: PageAskPays; readonly leaves: readonly LeavesTheWallet[] },
  watch: WaitingForTheChain = {}
): Promise<string> {
  const publicly = approved?.pays === 'public';
  let own = '';
  if (publicly) {
    if (approved.leaves.length !== 1 || approved.leaves[0]?.kind !== 'unshielded') {
      throw new BalanceRefused(
        'what you approved is not one public amount, so this wallet pays nothing. Nothing has been paid.'
      );
    }
    if (doors.ownPublicAddress === undefined) {
      throw new BalanceRefused(
        'this wallet could not read its own public address, so it pays nothing publicly. Nothing has been paid.'
      );
    }
    own = doors.ownPublicAddress();
  }
  const facade = await doors.facade();
  /* Only the part that pays has to have read the chain: a public deposit adds public coins and nothing else. */
  const paying = publicly ? [facade.unshielded] : [facade.shielded];
  await untilItHasReadTheChain(paying, watch);
  if (watch.stillWanted?.() === false) {
    throw new BalanceRefused('you chose not to pay, so this wallet added nothing. Nothing has been paid.');
  }
  /* Read again once the facade is on this wallet's ledger, when the read just finished was made before it. */
  if (!(await readOnThisWalletsLedger(facade, () => untilItHasReadTheChain(paying, watch)))) {
    throw new BalanceRefused(`${NOT_ON_THIS_WALLETS_LEDGER} Nothing has been paid.`);
  }
  watch.onBalancing?.();
  const now = doors.now ?? Date.now;
  const recipe = await facade.balanceUnboundTransaction(facade.adoptTransaction(tx.serialize(), 'Unbound'), {
    ttl: new Date(now() + PAGE_TTL_MS),
    tokenKindsToBalance: publicly ? [...PUBLIC_DEPOSIT_TOKEN_KINDS] : [...PAGE_TOKEN_KINDS]
  });
  /* From this line coins are booked, and every way out below lets them go. */
  try {
    if (publicly) {
      const why = whyThePublicBalancingIsNotWhatWasApproved(recipe, approved.leaves[0]!, own);
      if (why !== null) throw new NotAsApproved(`${why}, so it signed nothing. Nothing has been paid.`);
    }
    const signed = await facade.signRecipe(recipe, doors.signSegment());
    const finished = base64FromBytes((await facade.finalizeRecipe(signed)).serialize());
    if (watch.handOver !== undefined && !watch.handOver(finished)) {
      throw new NotHandedOver(
        'This payment was not handed to the page, because the request had already ended there. ' +
          'Nothing has been paid.'
      );
    }
    return finished;
  } catch (e) {
    try {
      await facade.revert(recipe);
    } catch {
      /* the original failure is the one to report */
    }
    throw e;
  }
}
