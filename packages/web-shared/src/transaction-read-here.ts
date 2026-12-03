/**
 * **WHAT A TRANSACTION SAYS OF ITSELF, READ FROM ITS OWN BYTES**: its identifiers, its time to live, and the
 * public deposits and coins it carries for a contract, with nothing taken from whoever handed it over.
 */
import type * as Ledger from '@midnightntwrk/ledger-v9';

import type { CallAsBuilt } from '../../../src/midnight/note-index.js';
import {
  PUBLIC_DEPOSIT_ENTRY,
  type PublicDepositCallRefusal,
  publicTakesOfTranscript,
  readPublicDepositCall
} from './public-deposit-call.js';
import { hex } from './vault-builder.js';

/** What a transaction says of itself, read from its own bytes, with nothing taken from whoever handed them over. */
export interface TransactionRead {
  /** Every identifier the chain can be asked about it by. Binding it and merging a fee into it leave each one as it was. */
  readonly identifiers: readonly string[];
  /** The earliest time to live across its intents (milliseconds since the epoch): after it the transaction can no longer land. Null when an intent carries none this can read. */
  readonly timeToLive: number | null;
  /** Every contract call it makes. A deploy is not a call and is not listed. */
  readonly calls: readonly CallAsBuilt[];
  /** Every private coin it creates for a contract, as an output or, made and spent inside it, `madeAndSpent`; not a
   * person's coin. Null when an offer cannot be read, so an unread offer is never taken for one that creates nothing. */
  readonly coinsForContracts?: readonly CoinForAContract[] | null;
  /**
   * Every public token each call takes in, as its proven transcripts state it. Null when a call's transcript cannot be
   * read, so an unread call is never taken for one that takes nothing.
   */
  readonly publicTakes?: readonly PublicTake[] | null;
  /** Every call it makes to a vault's public deposit, each with what it puts in or why it is no such call (`readPublicDepositCall`). */
  readonly publicDeposits?: readonly PublicDepositInTransaction[];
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

const bareHex = (v: unknown): string => String(v).toLowerCase().replace(/^0x/u, '');

/** The coins an offer creates for a contract, or null when the offer cannot be read. */
const coinsForContractsIn = (offer: unknown): CoinForAContract[] | null => {
  if (offer === undefined || offer === null) return [];
  const o = offer as { outputs?: unknown; transients?: unknown };
  const found: CoinForAContract[] = [];
  for (const [list, madeAndSpent] of [
    [o.outputs, false],
    [o.transients, true]
  ] as const) {
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) return null;
    const coins: readonly unknown[] = list;
    for (const coin of coins) {
      if (coin === null || typeof coin !== 'object') return null;
      const contractAddress: unknown = 'contractAddress' in coin ? coin.contractAddress : undefined;
      const commitment: unknown = 'commitment' in coin ? coin.commitment : undefined;
      if (contractAddress === undefined || contractAddress === null) continue;
      if (typeof commitment !== 'string' && !(commitment instanceof Uint8Array)) return null;
      found.push({
        contract: bareHex(contractAddress),
        commitment: commitment instanceof Uint8Array ? hex(commitment) : bareHex(commitment),
        ...(madeAndSpent ? { madeAndSpent: true as const } : {})
      });
    }
  }
  return found;
};

/** The public tokens one call's transcripts take in, or null when a transcript cannot be read. */
const publicTakesOf = (
  address: string,
  entryPoint: string,
  action: { guaranteedTranscript?: unknown; fallibleTranscript?: unknown }
): PublicTake[] | null => {
  const takes: PublicTake[] = [];
  for (const transcript of [action.guaranteedTranscript, action.fallibleTranscript]) {
    if (transcript === undefined || transcript === null) continue;
    const read = publicTakesOfTranscript(transcript);
    if (typeof read === 'string') return null;
    for (const take of read) takes.push({ address, entryPoint, colour: take.colour, amount: take.value.toString() });
  }
  return takes;
};

/** Any transaction the chain takes: proved or not, bound or not. */
type AnyTransaction = Ledger.Transaction<Ledger.Signaturish, Ledger.Proofish, Ledger.Bindingish>;

/** What a transaction's bytes are read with: the ledger's own reader, or a test's reader of one built unproven. */
export interface TransactionReader {
  readonly ledger: {
    readonly Transaction: {
      deserialize(s: 'signature', p: 'proof', b: 'binding' | 'pre-binding', bytes: Uint8Array): AnyTransaction;
    };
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
    const listed: unknown = typeof tx?.identifiers === 'function' ? tx.identifiers() : [];
    identifiers = Array.isArray(listed) ? listed.map(String) : [];
  } catch {
    return null;
  }
  const intents = tx?.intents instanceof Map ? [...tx.intents.entries()] : [];
  let timeToLive: number | null = intents.length === 0 ? null : Number.POSITIVE_INFINITY;
  const calls: CallAsBuilt[] = [];
  let publicTakes: PublicTake[] | null = [];
  const publicDeposits: PublicDepositInTransaction[] = [];
  for (const [segment, intent] of intents) {
    const ttl: unknown = intent?.ttl;
    if (!(ttl instanceof Date) || !Number.isFinite(ttl.getTime())) timeToLive = null;
    else if (timeToLive !== null) timeToLive = Math.min(timeToLive, ttl.getTime());
    for (const action of Array.isArray(intent?.actions) ? intent.actions : []) {
      if (typeof action !== 'object' || action === null || !('entryPoint' in action)) continue;
      if (action.entryPoint === undefined || action.address === undefined) continue;
      const parts: number[] = [];
      if (action.guaranteedTranscript !== undefined && action.guaranteedTranscript !== null) parts.push(0);
      if (action.fallibleTranscript !== undefined && action.fallibleTranscript !== null) parts.push(Number(segment));
      const address = String(action.address).toLowerCase().replace(/^0x/u, '');
      const entryPoint =
        action.entryPoint instanceof Uint8Array
          ? new TextDecoder().decode(action.entryPoint)
          : String(action.entryPoint);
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
  let coinsForContracts: CoinForAContract[] | null = coinsForContractsIn(tx.guaranteedOffer);
  if (tx.fallibleOffer !== undefined && tx.fallibleOffer !== null) {
    if (!(tx.fallibleOffer instanceof Map)) coinsForContracts = null;
    else {
      for (const offer of tx.fallibleOffer.values()) {
        const more = coinsForContractsIn(offer);
        coinsForContracts = coinsForContracts === null || more === null ? null : [...coinsForContracts, ...more];
      }
    }
  }
  return { identifiers, timeToLive, calls, coinsForContracts, publicTakes, publicDeposits };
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
