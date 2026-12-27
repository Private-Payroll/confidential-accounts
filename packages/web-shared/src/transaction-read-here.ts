/**
 * **WHAT A TRANSACTION SAYS OF ITSELF, READ FROM ITS OWN BYTES**: its identifiers, its time to live, and the
 * public deposits and coins it carries for a contract, with nothing taken from whoever handed it over.
 */
import type * as Ledger from '@midnightntwrk/ledger-v9';
import { fromBase64, toBase64 } from 'vaults-core/core/base64-bytes.js';
import { bare, nameOf } from 'vaults-core/core/crypto.js';
import { type CallAndItsClaims, callAndItsClaims } from 'vaults-core/midnight/calls-a-vault-claims.js';
import { deadlineOf } from 'vaults-core/midnight/intent-lifetime.js';
import type { CallAsBuilt } from 'vaults-core/midnight/note-index.js';
import {
  PUBLIC_DEPOSIT_ENTRY,
  type PublicDepositCallRefusal,
  publicTakesOfTranscript,
  readPublicDepositCall
} from 'vaults-core/midnight/public-deposit-call.js';

/** What a transaction says of itself, read from its own bytes, with nothing taken from whoever handed them over. */
export interface TransactionRead {
  /** Every identifier the chain can be asked about it by. Binding it and merging a fee into it leave each one as it was. */
  readonly identifiers: readonly string[];
  /** The earliest time to live across its intents (milliseconds since the epoch): after it the transaction can no longer land. Null when it has no intent, or a deadline past any date. */
  readonly timeToLive: number | null;
  /** Every contract call it makes. A deploy is not a call and is not listed. */
  readonly calls: readonly CallAsBuilt[];
  /** Each intent's calls as a claim names them, with the calls each one's proof claims; an intent that claims nothing is empty. */
  readonly claims: readonly (readonly CallAndItsClaims[])[];
  /** Every private coin it creates for a contract, as an output or, made and spent inside it, `madeAndSpent`; not a
   * person's coin. A reader that did not read the offers leaves it out, never empty. */
  readonly coinsForContracts?: readonly CoinForAContract[];
  /**
   * Every public token each call takes in, as its proven transcripts state it. Null when a call takes in a token that
   * is not public, so such a call is never taken for one that takes nothing.
   */
  readonly publicTakes?: readonly PublicTake[] | null;
  /** Every call it makes to a vault's public deposit, each with what it puts in or why it is no such call (`readPublicDepositCall`). */
  readonly publicDeposits?: readonly PublicDepositInTransaction[];
  /** The same transaction finished and bound, base64, when it was asked for: every send of it carries these very bytes. */
  readonly finished?: string;
}

/** One call to a vault's public deposit in a transaction: the vault (as `CallAsBuilt` names it) and the ledger colour (lower-case hex) and amount (base units, decimal) it puts in, or why it is no such call. */
type PublicDepositInTransaction =
  | { readonly vault: string; readonly colour: string; readonly amount: string }
  | { readonly vault: string; readonly refused: PublicDepositCallRefusal };

/** A private coin a transaction creates for a contract: the contract (lower-case hex without a prefix) and the coin's commitment as the ledger records it (lower-case hex); `madeAndSpent` when it is spent in the same transaction. */
interface CoinForAContract {
  readonly contract: string;
  readonly commitment: string;
  readonly madeAndSpent?: true;
}

/** A public token one call takes in: the contract and circuit taking it (as `CallAsBuilt` names them), the ledger colour (lower-case hex) and the amount (base units, decimal). */
interface PublicTake {
  readonly address: string;
  readonly entryPoint: string;
  readonly colour: string;
  readonly amount: string;
}

/** Any transaction the chain takes: proved or not, bound or not. */
type AnyTransaction = Ledger.Transaction<Ledger.Signaturish, Ledger.Proofish, Ledger.Bindingish>;

/** The coins an offer creates for a contract. */
const coinsForContractsIn = (offer: Ledger.ZswapOffer<Ledger.Proofish> | undefined): CoinForAContract[] => {
  if (offer === undefined) return [];
  const made = [
    ...offer.outputs.map((coin) => ({ coin, madeAndSpent: false })),
    ...offer.transients.map((coin) => ({ coin, madeAndSpent: true }))
  ];
  return made.flatMap(({ coin, madeAndSpent }) =>
    coin.contractAddress === undefined
      ? []
      : [
          {
            contract: bare(coin.contractAddress),
            commitment: bare(coin.commitment),
            ...(madeAndSpent ? { madeAndSpent: true as const } : {})
          }
        ]
  );
};

/** The public tokens one call's transcripts take in, or null when a transcript takes in a token that is not public. */
const publicTakesOf = (
  address: string,
  entryPoint: string,
  call: Ledger.ContractCall<Ledger.Proofish>
): PublicTake[] | null => {
  const takes: PublicTake[] = [];
  for (const transcript of [call.guaranteedTranscript, call.fallibleTranscript]) {
    if (transcript === undefined) continue;
    const read = publicTakesOfTranscript(transcript);
    if (typeof read === 'string') return null;
    for (const take of read) takes.push({ address, entryPoint, colour: take.colour, amount: take.value.toString() });
  }
  return takes;
};

/** What a transaction's bytes are read with: the ledger's own reader, or a test's reader of one built unproven. */
export interface TransactionReader {
  readonly ledger: {
    readonly Transaction: {
      deserialize(s: 'signature', p: 'proof', b: 'binding' | 'pre-binding', bytes: Uint8Array): AnyTransaction;
    };
    readonly entryPointHash: typeof Ledger.entryPointHash;
  };
}

/** A transaction read from its bytes, finished and bound or proved and not yet bound; null when it is neither, so
 * unreadable bytes never pass for one that has run out. Its time to live is its earliest intent's, as the chain checks. */
export function readTransaction(deps: TransactionReader, bytes: Uint8Array): TransactionRead | null {
  let tx: AnyTransaction;
  try {
    tx = deps.ledger.Transaction.deserialize('signature', 'proof', 'binding', bytes);
  } catch {
    try {
      tx = deps.ledger.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes);
    } catch {
      return null;
    }
  }
  let identifiers: string[];
  try {
    identifiers = tx.identifiers();
  } catch {
    return null;
  }
  const intents = [...(tx.intents ?? new Map<number, never>()).entries()];
  const timeToLive = deadlineOf(tx);
  const calls: CallAsBuilt[] = [];
  let publicTakes: PublicTake[] | null = [];
  const publicDeposits: PublicDepositInTransaction[] = [];
  const claims: CallAndItsClaims[][] = [];
  for (const [segment, intent] of intents) {
    const claimsOfThisIntent: CallAndItsClaims[] = [];
    claims.push(claimsOfThisIntent);
    for (const action of intent.actions) {
      if (!('entryPoint' in action)) continue;
      claimsOfThisIntent.push(callAndItsClaims(action, deps.ledger.entryPointHash));
      const parts: number[] = [];
      if (action.guaranteedTranscript !== undefined) parts.push(0);
      if (action.fallibleTranscript !== undefined) parts.push(segment);
      const address = bare(action.address);
      const entryPoint = nameOf(action.entryPoint);
      calls.push({ address, entryPoint, segments: parts });
      const takes = publicTakesOf(address, entryPoint, action);
      publicTakes = publicTakes === null || takes === null ? null : [...publicTakes, ...takes];
      if (entryPoint === PUBLIC_DEPOSIT_ENTRY) {
        const deposit = readPublicDepositCall(action, address);
        publicDeposits.push(
          'refused' in deposit
            ? { vault: address, refused: deposit.refused }
            : { vault: address, colour: deposit.colour, amount: deposit.amount.toString() }
        );
      }
    }
  }
  const offers = [tx.guaranteedOffer, ...(tx.fallibleOffer?.values() ?? [])];
  const coinsForContracts = offers.flatMap(coinsForContractsIn);
  return { identifiers, timeToLive, calls, claims, coinsForContracts, publicTakes, publicDeposits };
}

/** The transaction finished and bound, so nobody it is handed to can change it; one already bound is given back as it is. */
function finishedBytes(deps: TransactionReader, bytes: Uint8Array): Uint8Array {
  try {
    deps.ledger.Transaction.deserialize('signature', 'proof', 'binding', bytes);
    return bytes;
  } catch {
    return deps.ledger.Transaction.deserialize('signature', 'proof', 'pre-binding', bytes).bind().serialize();
  }
}

/** What a page is told of a transaction it hands over, with its finished bytes when it asks for them. */
export function transactionReadAndFinished(
  deps: TransactionReader,
  asked: { readonly transaction: string; readonly finish?: true }
): TransactionRead | null {
  const bytes = fromBase64(asked.transaction);
  const read = readTransaction(deps, bytes);
  return read === null || asked.finish !== true ? read : { ...read, finished: toBase64(finishedBytes(deps, bytes)) };
}

/** The moment, in milliseconds since the epoch, after which the last of these transactions can no longer land; null
 * when there are none or one cannot be read, so an unread one never passes for one that has run out. */
export function newestTimeToLive(deps: TransactionReader, transactions: readonly Uint8Array[]): number | null {
  let newest: number | null = null;
  for (const bytes of transactions) {
    const ttl = readTransaction(deps, bytes)?.timeToLive ?? null;
    if (ttl === null) return null;
    newest = newest === null ? ttl : Math.max(newest, ttl);
  }
  return newest;
}
