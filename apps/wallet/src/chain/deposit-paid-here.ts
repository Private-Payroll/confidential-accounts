/** Puts this wallet's own coins into a deposit it built, private or public, and never pays its fee: DUST is added later. */
import { entryPointHash } from '@midnightntwrk/ledger-v9';
import type { DustKeysByEpoch, SignSegment, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { InsufficientFundsError } from '@midnightntwrk/wallet-sdk/capabilities/balancer';
import { Predicate } from 'effect';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { bare } from 'vaults-core/midnight/account-deploy.js';
import {
  type CallAndItsClaims,
  callAndItsClaims,
  type ClaimableCall,
  isADepositIntoThisVault,
  unclaimedCalls
} from 'vaults-core/midnight/calls-a-vault-claims.js';
import { FEE_LIFETIME_MS } from 'vaults-core/midnight/intent-lifetime.js';
import { causesOf } from 'vaults-core/midnight/wallet-sdk-failure.js';

import {
  everyCallIsThePublicDeposit,
  owedIn,
  readThePublicDeposit,
  whyThePublicBalancingIsNotWhatWasApproved
} from './a-public-deposit-read-for-itself.js';
import { BalanceRefused, NoOneCoinCovers } from './balance-refused.js';
import { NOT_ON_THIS_WALLETS_LEDGER, readOnThisWalletsLedger } from './carried.js';
import { untilItHasReadTheChain, type WaitingForTheChain } from './chain-read-wait.js';
import { fieldOf } from './fields-read-off-unknown-values.js';
import type { LedgerForSending } from './sent-straight-to-the-chain.js';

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
  | 'balanceFinalizedTransaction'
  | 'signRecipe'
  | 'finalizeRecipe'
  | 'estimateTransactionFee'
  | 'submitTransaction'
  | 'submissionService'
  | 'revert'
>;

export interface BalanceDoors {
  readonly ledger: () => Promise<LedgerForSending>;
  /**
   * Started, but maybe not done reading the chain: a wallet started on the press holds no coins until it has.
   * `payForTheDeposit` waits for that itself.
   */
  readonly facade: () => Promise<FacadeForBalancing>;
  /** This wallet's DUST keys, for when it pays a fee from its own DUST. */
  readonly dustKeys: () => DustKeysByEpoch;
  readonly signSegment: () => SignSegment;
  /** This wallet's own public address, as the ledger writes it. Asked only for a public deposit, whose change comes back here. */
  readonly ownPublicAddress?: () => string;
  readonly now?: () => number;
  /** Stops the wallet's parts these doors started. Safe to call when nothing was started. */
  readonly stop?: () => Promise<void>;
}

/** The only token kinds this wallet ever balances for a private deposit, and for a public one. */
export const PRIVATE_DEPOSIT_TOKEN_KINDS = ['shielded'] as const;
export const PUBLIC_DEPOSIT_TOKEN_KINDS = ['unshielded'] as const;

/** What a deposit takes from this wallet: private money for a coin, or public money as it is; one token and one amount. */
export interface TakenByTheDeposit {
  readonly kind: 'private' | 'public';
  readonly token: string;
  readonly amount: bigint;
}

/** What the wallet SDK said is short, at any depth: its tagged error, or the balancer's own, which names no amount. */
export const shortOf = (e: unknown): { readonly token: string; readonly amount: string } | null => {
  const thrown: unknown[] = e instanceof AggregateError ? e.errors : [e];
  const said = thrown
    .flatMap((each) => [...causesOf(each)])
    .find((c) => Predicate.isTagged(c, 'Wallet.InsufficientFunds') || c instanceof InsufficientFundsError);
  if (said === undefined) return null;
  const type = fieldOf(said, 'tokenType');
  return { token: String(fieldOf(type, 'raw') ?? type ?? ''), amount: String(fieldOf(said, 'amount') ?? '') };
};

/** True when the wallet SDK said the wallet does not hold enough. */
export const saysNotEnough = (e: unknown): boolean => shortOf(e) !== null;

const refused = (why: string): BalanceRefused => new BalanceRefused(`${why}. Nothing has been paid.`);

const isUnboundTransaction = (value: unknown): value is UnboundTransactionLike =>
  typeof value === 'object' && value !== null;

const readsItsClaims = (transcript: unknown): boolean =>
  transcript === undefined || Array.isArray(fieldOf(fieldOf(transcript, 'effects'), 'claimedContractCalls'));

/** Whether a call can be read for the calls it claims: its contract, its commitment and each transcript's effects. */
const isAReadableCall = (action: unknown): action is ClaimableCall =>
  typeof fieldOf(action, 'address') === 'string' &&
  typeof fieldOf(action, 'communicationCommitment') === 'string' &&
  readsItsClaims(fieldOf(action, 'guaranteedTranscript')) &&
  readsItsClaims(fieldOf(action, 'fallibleTranscript'));

/** Refuses a private deposit that spends a coin of its own or does not make exactly one coin, owned by the vault. */
function oneCoinForTheVault(offers: readonly ShieldedOfferLike[], vault: string): void {
  let coins = 0;
  for (const offer of offers) {
    if ((offer.inputs?.length ?? 0) > 0 || (offer.transients?.length ?? 0) > 0)
      throw refused('this deposit already spends coins of its own, and one built here spends none');
    for (const output of offer.outputs ?? []) {
      if (output?.contractAddress === undefined || bare(output.contractAddress) !== bare(vault))
        throw refused('this deposit creates a coin for someone other than the vault it names');
      coins += 1;
    }
  }
  if (coins !== 1) throw refused(`this deposit creates ${coins} coins in the vault, and a deposit creates exactly one`);
}

/** The one private token a deposit owes and how much of it; refuses anything else but its DUST fee. */
function onePrivateTokenOwed(tx: UnboundTransactionLike): TakenByTheDeposit {
  const [only, ...more] = owedIn(tx, 'shielded');
  if (only === undefined) throw refused('this deposit needs nothing from this wallet, so there is nothing to pay');
  if (more.length > 0)
    throw refused('this deposit needs more than one kind of token, and a deposit of one coin needs one');
  return { kind: 'private', token: only[0], amount: only[1] };
}

/** Each part's calls with what they claim; refuses anything but calls to the vault and the calls those claim. */
function callsIntoTheVault(tx: UnboundTransactionLike, vault: string): CallAndItsClaims[][] {
  const isTheVault = (address: string): boolean => address === bare(vault);
  const reads: CallAndItsClaims[][] = [];
  let calls = 0;
  for (const intent of tx.intents?.values() ?? []) {
    const actions = intent.actions ?? [];
    if (!actions.every((action) => fieldOf(action, 'entryPoint') !== undefined))
      throw refused("this deposit does something other than call a contract: it deploys one or changes one's rules");
    const made = actions.filter(isAReadableCall);
    if (made.length !== actions.length) throw refused('this deposit makes a call this wallet could not read');
    const claims = made.map((call) => callAndItsClaims(call, entryPointHash));
    if (unclaimedCalls(claims, isTheVault).length > 0)
      throw refused('this deposit calls a contract other than the vault it names');
    reads.push(claims);
    calls += made.filter((call) => isTheVault(bare(call.address))).length;
  }
  if (calls === 0) throw refused('this deposit calls nothing');
  return reads;
}

/**
 * Reads the deposit this wallet built and says what it takes from the wallet, private or public.
 * @throws BalanceRefused with a reason a person can read, when it is not one deposit into `vault` of `account`'s company
 */
export function readTheDeposit(
  ledger: LedgerForBalancing,
  transaction: string,
  { vault, account }: { readonly vault: string; readonly account: string }
): { readonly tx: UnboundTransactionLike; readonly takes: TakenByTheDeposit } {
  let read: unknown;
  try {
    read = ledger.Transaction.deserialize('signature', 'proof', 'pre-binding', fromBase64(transaction));
  } catch {
    throw refused('this wallet could not read the deposit it built');
  }
  if (!isUnboundTransaction(read)) throw refused('this wallet could not read the deposit it built');
  const tx = read;
  if (!(tx.intents instanceof Map) || tx.intents.size === 0) throw refused('this deposit calls nothing');
  const reads = callsIntoTheVault(tx, vault);
  /* Where the money goes is read from the coins the transaction creates, not from what it calls. */
  for (const intent of tx.intents.values()) {
    for (const offer of [intent.guaranteedUnshieldedOffer, intent.fallibleUnshieldedOffer]) {
      if (offer && ((offer.inputs?.length ?? 0) > 0 || (offer.outputs?.length ?? 0) > 0))
        throw refused('this deposit already moves public money, and one built here moves none');
    }
  }
  const offers = [tx.guaranteedOffer, ...(tx.fallibleOffer?.values() ?? [])].filter(
    (o): o is ShieldedOfferLike => o !== undefined && o !== null
  );
  if (offers.length === 0 && everyCallIsThePublicDeposit(tx)) return { tx, takes: readThePublicDeposit(tx, vault) };
  oneCoinForTheVault(offers, vault);
  const takes = onePrivateTokenOwed(tx);
  if (!reads.every((claims) => isADepositIntoThisVault(claims, vault, account)))
    throw refused("this deposit calls something other than this vault's deposit into the company's own account");
  return { tx, takes };
}

/** The wallet's part that pays, read up to the chain and on this wallet's ledger. */
async function readToPay(facade: FacadeForBalancing, publicly: boolean, watch: WaitingForTheChain): Promise<void> {
  /* Only the part that pays has to have read the chain: a public deposit adds public coins and nothing else. */
  const paying = publicly ? [facade.unshielded] : [facade.shielded];
  await untilItHasReadTheChain(paying, watch);
  if (watch.stillWanted?.() === false) throw refused('you stopped, so this wallet added nothing');
  /* Read again once the facade is on this wallet's ledger, when the read just finished was made before it. */
  if (!(await readOnThisWalletsLedger(facade, () => untilItHasReadTheChain(paying, watch))))
    throw new BalanceRefused(`${NOT_ON_THIS_WALLETS_LEDGER} Nothing has been paid.`);
}

/**
 * Pays what `readTheDeposit` read from this wallet's own coins, and answers the finished transaction as base64.
 * @throws NoOneCoinCovers for a public deposit no single coin covers, BalanceRefused when it cannot pay as read; what was
 *   set aside is let go
 */
export async function payForTheDeposit(
  doors: BalanceDoors,
  tx: UnboundTransactionLike,
  takes: TakenByTheDeposit,
  watch: WaitingForTheChain = {}
): Promise<string> {
  const publicly = takes.kind === 'public';
  const own = publicly ? doors.ownPublicAddress?.() : undefined;
  if (publicly && own === undefined) throw refused('this wallet could not read its own public address');
  const facade = await doors.facade();
  await readToPay(facade, publicly, watch);
  const now = doors.now ?? Date.now;
  const recipe = await facade.balanceUnboundTransaction(facade.adoptTransaction(tx.serialize(), 'Unbound'), {
    ttl: new Date(now() + FEE_LIFETIME_MS),
    tokenKindsToBalance: publicly ? [...PUBLIC_DEPOSIT_TOKEN_KINDS] : [...PRIVATE_DEPOSIT_TOKEN_KINDS]
  });
  /* From this line coins are booked, and every way out below lets them go. */
  try {
    if (own !== undefined) {
      const why = whyThePublicBalancingIsNotWhatWasApproved(recipe, takes, own);
      if (why === 'more-than-one-coin') throw new NoOneCoinCovers(takes.token, takes.amount);
      if (why !== null) throw refused(`${why}, so it signed nothing`);
    }
    const signed = await facade.signRecipe(recipe, doors.signSegment());
    return toBase64((await facade.finalizeRecipe(signed)).serialize());
  } catch (e) {
    try {
      await facade.revert(recipe);
    } catch {
      /* the original failure is the one to report */
    }
    throw e;
  }
}
