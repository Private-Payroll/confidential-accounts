/**
 * A live wallet adapted into the two parties the product knows: a company that balances, signs and lets go of its own
 * legs, and a fee payer that balances the fee, submits, and says what it expected to pay and what it paid.
 */
import type { PublicDataProvider } from '@midnightntwrk/midnight-js-types';
import type { MidnightWalletProvider } from '@midnightntwrk/testkit-js';
import { lifecycleEntriesOf, type WalletFacade } from '@midnightntwrk/wallet-sdk/facade';
import { BlockHash } from '@midnightntwrk/wallet-sdk/indexer-client';
import { HttpQueryClient } from '@midnightntwrk/wallet-sdk/indexer-client/effect';
import { Effect, Predicate } from 'effect';
import { firstValueFrom } from 'rxjs';
import { NETWORK_IDS, networkRecord } from 'vaults-core/core/networks.js';
import type { FeeCeiling } from 'vaults-core/midnight/fee-ceiling.js';
import { finalisedTransactionOf } from 'vaults-core/midnight/finalised-transaction.js';
import {
  dustViewHeight,
  type FeePayerView,
  finalisedHandleFor,
  type SponsorWallet,
  type SponsorWalletHeld,
  WalletFeeSponsor
} from 'vaults-core/midnight/sponsor.js';
import type { SponsoredFeeSink } from 'vaults-core/midnight/sponsored-fees.js';
import { type BalancingWallet, SponsoredCustomerWallet } from 'vaults-core/midnight/wallet.js';

import type { FundedParties } from '../src/wiring/write-capability-for-deployment.js';
import { dustIndexerHttpOf, dustNumbers, dustProgressOf, networkHeightAt } from './dust-wallet.js';
import type { FeePayerHolder } from './fee-payer-held.js';

/** What a bring-up hands over: the testkit's wallet provider, which holds the keys, and the facade inside it. */
export interface LiveWalletParts {
  readonly provider: Pick<MidnightWalletProvider, 'unshieldedKeystore' | 'getCoinPublicKey' | 'getEncryptionPublicKey'>;
  readonly facade: WalletFacade;
  /** Reads the two balances, so the fee payer can report remaining capacity. */
  dust(): bigint;
  night(): bigint;
}

/**
 * What a submitted transaction cost, read as the chain's `paidFees`: null for every failure, waiting too long included,
 * because it runs after the money has moved and the indexer's wait never says no.
 *
 * @param publicDataProvider The indexer the transaction's record is read from.
 * @param waitMs How long a reading may take.
 * @returns A reader of a transaction's charged fee.
 */
export function paidFeeFrom(
  publicDataProvider: Pick<PublicDataProvider, 'watchForTxData'>,
  waitMs = 60_000
): (ref: string) => Promise<bigint | null> {
  return async (ref: string) => {
    try {
      const answered = await Promise.race([
        publicDataProvider.watchForTxData(ref),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs))
      ]);
      const fees = Predicate.hasProperty(answered, 'fees') ? answered.fees : undefined;
      const paid = Predicate.hasProperty(fees, 'paidFees') ? fees.paidFees : undefined;
      return typeof paid === 'bigint' || typeof paid === 'number' || (typeof paid === 'string' && paid !== '')
        ? BigInt(paid)
        : null;
    } catch {
      /* A reading that did not arrive is recorded as one that did not arrive. */
      return null;
    }
  };
}

const views = new WeakMap<object, FeePayerView>();

const sameAddress = (a: URL, b: URL): boolean =>
  a.protocol === b.protocol && a.host === b.host && a.pathname === b.pathname;

/**
 * The indexer's query address beside its subscription address, with the same query: a network record's own query
 * address for a subscription address it names, otherwise the same path over http without its `/ws`.
 *
 * @param wsUrl The indexer's subscription address.
 * @returns Its query address.
 */
export const indexerHttpOf = (wsUrl: string): string => {
  const ws = new URL(wsUrl);
  const recorded = NETWORK_IDS.map((id) => networkRecord(id).endpoints).find(
    (e) => e !== null && sameAddress(new URL(e.indexerWs), ws)
  );
  const http = recorded ? new URL(recorded.indexer) : new URL(ws.href.replace(/^ws/u, 'http'));
  if (!recorded) http.pathname = http.pathname.replace(/\/ws\/?$/u, '');
  http.search = ws.search;
  return http.toString();
};

/**
 * The time of the newest block the indexer names, in milliseconds: the time a transaction's deadline is held to.
 *
 * @param httpUrl The indexer's query address.
 * @returns The block's time.
 * @throws {Error} When the indexer does not answer within fifteen seconds, so nothing is released on a guess.
 */
export async function newestBlockTimeAt(httpUrl: string): Promise<number> {
  const { block } = await BlockHash.run({ offset: null }).pipe(
    Effect.provide(HttpQueryClient.layer({ url: httpUrl })),
    Effect.scoped,
    Effect.timeout('15 seconds'),
    Effect.runPromise
  );
  const time = block?.timestamp;
  if (time === undefined || !Number.isSafeInteger(time) || time <= 0)
    throw new Error('the indexer named no newest block');
  return time;
}

/** The parts of a running wallet the fee payer's view reads. */
interface ViewedWallet {
  state(): { subscribe(observer: { next: (state: unknown) => void }): unknown };
  queryTxHistoryByHash(hash: string): Promise<unknown>;
  readonly dust: unknown;
}

const isViewedWallet = (x: unknown): x is ViewedWallet =>
  typeof x === 'object' &&
  x !== null &&
  typeof Reflect.get(x, 'state') === 'function' &&
  typeof Reflect.get(x, 'queryTxHistoryByHash') === 'function';

/**
 * The fee payer's view of the network's DUST, one per wallet and shared by every fee payer built over it, because the
 * last payment the network accepted belongs to the wallet.
 *
 * @param facade The running wallet.
 * @param tipAt How the newest block's height is read from the indexer.
 * @param note Where refusals are written down for the operator.
 * @param blockTimeAt How the newest block's time is read from the indexer.
 * @returns The view, or undefined for anything that is not a running wallet, which then pays without waiting.
 */
export function feePayerViewOf(
  facade: unknown,
  tipAt: (httpUrl: string) => Promise<bigint> = (url) => networkHeightAt(url),
  note: (line: string) => void = (line) => console.log(`      fee payer: ${line}`),
  blockTimeAt: (httpUrl: string) => Promise<number> = newestBlockTimeAt
): FeePayerView | undefined {
  if (!isViewedWallet(facade)) return undefined;
  const kept = views.get(facade);
  if (kept) return kept;
  let latest: unknown = null;
  facade.state().subscribe({
    next: (s) => {
      latest = s;
    }
  });
  let lastTip: bigint | null = null;
  const view: FeePayerView = {
    lastAccepted: null,
    applied: () => dustViewHeight(dustProgressOf(latest)),
    tip: async () => {
      const http = dustIndexerHttpOf(facade.dust);
      if (http === null) throw new Error("the wallet names no indexer to read the network's newest block from");
      lastTip = await tipAt(http);
      return lastTip;
    },
    shows: async (transactionHash: string) => {
      const entry = await facade.queryTxHistoryByHash(transactionHash);
      return Predicate.hasProperty(entry, 'dust') && entry.dust !== undefined && entry.dust !== null;
    },
    numbers: () => dustNumbers(latest, lastTip),
    note,
    chainTime: async () => {
      const http = dustIndexerHttpOf(facade.dust);
      if (http === null) throw new Error('the wallet names no indexer to read the newest block from');
      return blockTimeAt(http);
    }
  };
  views.set(facade, view);
  return view;
}

/**
 * The fee payer's wallet, every member bound straight off the facade, so each step has the shape the SDK publishes.
 *
 * @param w The live wallet.
 * @param paidFee How a submitted transaction's charged fee is read.
 * @returns The wallet the fee payer pays with.
 */
export function sponsorWalletOver(w: LiveWalletParts, paidFee: (ref: string) => Promise<bigint | null>): SponsorWallet {
  const facade = w.facade;
  return {
    handleOf: finalisedHandleFor(facade.adoptTransaction.bind(facade)),
    ledgerTransactionOf: finalisedTransactionOf,
    balanceFinalizedTransaction: facade.balanceFinalizedTransaction.bind(facade),
    finalizeRecipe: facade.finalizeRecipe.bind(facade),
    submitTransaction: facade.submitTransaction.bind(facade),
    /* Releases what the fee payer booked and nothing spent, through the wallet SDK. */
    revert: facade.revert.bind(facade),
    /* The whole fee, the leg the fee payer adds included: the cheaper call beside it prices the transaction alone. */
    estimateFee: (tx, ttl) => facade.estimateTransactionFee(tx, { ttl }),
    paidFee,
    balances: () => Promise.resolve({ dust: w.dust(), night: w.night() }),
    lifecycle: async () => lifecycleEntriesOf(await firstValueFrom(facade.transactionLifecycleService.state())),
    view: feePayerViewOf(facade)
  };
}

/**
 * The company's wallet: it balances only the legs the company owns, so the DUST key it is handed is never used.
 *
 * @param w The live wallet.
 * @returns The company's side of a sponsored transaction.
 */
export function customerWalletOver(w: LiveWalletParts): SponsoredCustomerWallet {
  const facade = w.facade;
  const wallet: BalancingWallet = {
    adoptTransaction: facade.adoptTransaction.bind(facade),
    balanceUnboundTransaction: facade.balanceUnboundTransaction.bind(facade),
    signRecipe: facade.signRecipe.bind(facade),
    finalizeRecipe: facade.finalizeRecipe.bind(facade),
    /* The coins this releases are the company's, on a device the service does not operate. */
    revert: facade.revert.bind(facade)
  };
  return new SponsoredCustomerWallet(wallet, (payload) => w.provider.unshieldedKeystore.signDataAsync(payload), {
    coinPublicKey: w.provider.getCoinPublicKey(),
    encryptionPublicKey: w.provider.getEncryptionPublicKey()
  });
}

/**
 * The fee payer over a live wallet; its record is required, because which company a fee was for cannot be read back
 * off a shielded transaction, and its ceiling is the most one transaction may spend.
 *
 * @param payer The fee payer's live wallet.
 * @param paidFee How a submitted transaction's charged fee is read.
 * @param feeRecord Where each fee is recorded.
 * @param onPay Told each fee paid and the DUST left.
 * @param ceiling The most one transaction may spend.
 * @returns The fee payer.
 */
export function feePayerOver(
  payer: LiveWalletParts,
  paidFee: (ref: string) => Promise<bigint | null>,
  feeRecord: SponsoredFeeSink,
  onPay: (info: { fee?: bigint; remaining?: bigint }) => void,
  ceiling: FeeCeiling
): WalletFeeSponsor {
  return sponsorOver(sponsorWalletOver(payer, paidFee), feeRecord, onPay, ceiling);
}

/**
 * The fee payer over a held wallet, which pays with the wallet the holder hands over between two payments and asks
 * the holder to build it again when it finds it stuck or failing.
 *
 * @param holder Where the fee payer's wallet is held.
 * @param paidFee How a submitted transaction's charged fee is read.
 * @param feeRecord Where each fee is recorded.
 * @param onPay Told each fee paid and the DUST left.
 * @param ceiling The most one transaction may spend.
 * @returns The fee payer.
 */
export function feePayerHeldOver(
  holder: FeePayerHolder,
  paidFee: (ref: string) => Promise<bigint | null>,
  feeRecord: SponsoredFeeSink,
  onPay: (info: { fee?: bigint; remaining?: bigint }) => void,
  ceiling: FeeCeiling
): WalletFeeSponsor {
  const held: SponsorWalletHeld = {
    next: () => {
      const handed = holder.settle();
      return handed === null ? null : sponsorWalletOver(handed, paidFee);
    },
    recover: (why) => holder.recover(why)
  };
  return sponsorOver(sponsorWalletOver(holder.current(), paidFee), feeRecord, onPay, ceiling, held);
}

function sponsorOver(
  wallet: SponsorWallet,
  feeRecord: SponsoredFeeSink,
  onPay: (info: { fee?: bigint; remaining?: bigint }) => void,
  ceiling: FeeCeiling,
  held?: SponsorWalletHeld
): WalletFeeSponsor {
  if (!feeRecord || typeof feeRecord.record !== 'function') {
    throw new Error(
      'a fee payer was about to be built with nowhere to record what it pays. Which company ' +
        'a sponsored transaction was for cannot be recovered from the transaction afterwards, ' +
        'so nothing was built and nothing was spent.'
    );
  }
  return new WalletFeeSponsor(wallet, ceiling, onPay, feeRecord, undefined, held);
}

/**
 * Two live wallets, turned into the pair the product is handed.
 *
 * @param payer The fee payer's live wallet.
 * @param company The company's live wallet.
 * @param paidFee How a submitted transaction's charged fee is read.
 * @param feeRecord Where each fee is recorded.
 * @param onPay Told each fee paid and the DUST left.
 * @param ceiling The most one transaction may spend.
 * @returns The company and its fee payer.
 */
export function fundedPartiesOver(
  payer: LiveWalletParts,
  company: LiveWalletParts,
  paidFee: (ref: string) => Promise<bigint | null>,
  feeRecord: SponsoredFeeSink,
  onPay: (info: { fee?: bigint; remaining?: bigint }) => void,
  ceiling: FeeCeiling
): FundedParties {
  return {
    sponsor: feePayerOver(payer, paidFee, feeRecord, onPay, ceiling),
    customer: customerWalletOver(company)
  };
}
