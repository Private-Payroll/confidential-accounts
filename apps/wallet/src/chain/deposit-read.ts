/** A deposit this wallet built, read back: what it takes from the wallet, and that it goes into the one vault it names. */
import { entryPointHash } from '@midnightntwrk/ledger-v9';
import { fromBase64 } from 'vaults-core/core/base64-bytes.js';
import { bare } from 'vaults-core/midnight/account-deploy.js';
import {
  type CallAndItsClaims,
  callAndItsClaims,
  type ClaimableCall,
  isADepositIntoThisVault,
  unclaimedCalls
} from 'vaults-core/midnight/calls-a-vault-claims.js';

import { everyCallIsThePublicDeposit, owedIn, readThePublicDeposit } from './a-public-deposit-read-for-itself.js';
import { BalanceRefused } from './balance-refused.js';
import { fieldOf } from './fields-read-off-unknown-values.js';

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

/** What a deposit takes from this wallet: private money for a coin, or public money as it is; one token and one amount. */
export interface TakenByTheDeposit {
  readonly kind: 'private' | 'public';
  readonly token: string;
  readonly amount: bigint;
}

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
