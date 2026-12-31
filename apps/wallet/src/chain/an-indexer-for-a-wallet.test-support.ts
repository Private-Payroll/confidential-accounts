/** A stand-in for the indexer of a chain with no DUST, under the real wallet library: it names its blocks, tells which coins
 * moved and how a transaction ended, and keeps what it was asked. */
import {
  createShieldedCoinInfo,
  LedgerParameters,
  LedgerState,
  sampleIntentHash,
  shieldedToken,
  Transaction,
  TransactionContext,
  ZswapOffer,
  ZswapOutput,
  type ZswapSecretKeys
} from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { askingForNoProof } from 'vaults-core/testing/a-dust-chain.test-support.js';
import { type Asked, stubTheWebSocket } from 'vaults-core/testing/an-indexer-over-its-socket.test-support.js';
import { vi } from 'vitest';

import { NIGHT_UNSHIELDED_RAW } from './balance-state.js';

type Fields = Readonly<Record<string, unknown>>;

/** A public coin as the indexer tells it. */
export interface CoinTold {
  readonly value: string;
  readonly owner: string;
  readonly tokenType: string;
  readonly intentHash: string;
  readonly outputIndex: number;
  readonly ctime: number;
  readonly registeredForDustGeneration: boolean;
}

/** A coin of NIGHT paid to `owner`, by a transaction of its own. */
export const nightCoin = (owner: string, stars: bigint): CoinTold => ({
  value: String(stars),
  owner,
  tokenType: NIGHT_UNSHIELDED_RAW,
  intentHash: sampleIntentHash(),
  outputIndex: 0,
  ctime: Math.floor(Date.now() / 1000) - 600,
  registeredForDustGeneration: false
});

/** The events of a chain on which each of `payments`, by whose keys receives it, made one private coin: the ledger's own. */
export function privateEventsOf(
  payments: readonly { readonly to: ZswapSecretKeys; readonly amount: bigint }[]
): string[] {
  const at = new Date();
  const seconds = BigInt(Math.floor(at.getTime() / 1000));
  const strictness = askingForNoProof();
  let ledger = LedgerState.blank('undeployed');
  return payments.flatMap(({ to, amount }) => {
    const token = shieldedToken().raw;
    const output = ZswapOutput.new(createShieldedCoinInfo(token, amount), 0, to.coinPublicKey, to.encryptionPublicKey);
    const paid = Transaction.fromParts('undeployed', ZswapOffer.fromOutput(output, token, amount)).eraseProofs();
    const context = new TransactionContext(ledger, {
      secondsSinceEpoch: seconds,
      secondsSinceEpochErr: 30,
      parentBlockHash: '00'.repeat(32),
      lastBlockTime: seconds - 6n
    });
    const [next, result] = ledger.apply(paid.wellFormed(ledger, strictness, at), context);
    if (result.type !== 'success') throw new Error(result.toString());
    ledger = next.postBlockUpdate(at);
    return result.events.map((event) => Buffer.from(event.serialize()).toString('hex'));
  });
}

export interface Moved {
  readonly created?: readonly CoinTold[];
  readonly spent?: readonly CoinTold[];
  readonly identifiers?: readonly string[];
}

const PROTOCOL = Number(DefaultForkSchedule.v9);
const PARAMETERS = Buffer.from(LedgerParameters.initialParameters().serialize()).toString('hex');
/** The root of an empty DUST tree, as the indexer writes it. */
const NO_DUST = '00';

export class IndexerForAWallet {
  /** The first block's hash; null while nothing over HTTP is answered. */
  firstBlock: string | null = 'aa'.repeat(32);
  /** Whether the public part's subscription is told anything. */
  tells = true;
  /** The chain's private events, each a coin made, and how many of them it tells. */
  privateEvents: readonly string[] = [];
  privateTold = Infinity;
  /** How many private coins its newest block says were ever made; null for one coin each event. */
  privateCoinsMade: number | null = null;
  /** Its newest block; a time of null is now. */
  newestBlock: { height: number; time: number | null } = { height: 10, time: null };
  /** What it answers about one transaction, asked by an identifier: its status, null for none, or a throw for no answer. */
  statusOf: (identifier: string) => string | null = () => null;
  readonly asked: { readonly of: string; readonly variables: Fields }[] = [];
  readonly #moves: { readonly id: number; readonly told: Fields }[] = [];
  readonly #open = new Set<(id: number | null) => void>();

  constructor() {
    vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
      if (this.firstBlock === null) throw new TypeError('fetch failed');
      const said: { query: string; variables?: Fields } = JSON.parse(String(init.body));
      return Response.json({ data: this.#answer(said.query, said.variables ?? {}) });
    });
    stubTheWebSocket((asked, next) => this.#subscribed(asked, next));
  }

  /** Puts a transaction in the chain that moved public coins of the wallet. */
  move({ created = [], spent = [], identifiers = [] }: Moved): void {
    const id = this.#moves.length + 1;
    const hash = String(id).padStart(64, '0');
    this.#moves.push({
      id,
      told: {
        type: 'UnshieldedTransaction',
        transaction: {
          type: 'RegularTransaction',
          id,
          hash,
          protocolVersion: PROTOCOL,
          identifiers,
          block: { hash, height: id, timestamp: Date.now() },
          fees: { paidFees: '0', estimatedFees: '0' },
          transactionResult: { status: 'SUCCESS', segments: null }
        },
        createdUtxos: created,
        spentUtxos: spent
      }
    });
    for (const tell of this.#open) tell(id);
  }

  #answer(query: string, variables: Fields): Fields {
    const of = /\{\s*(\w+)/u.exec(query)?.[1] ?? '';
    this.asked.push({ of, variables });
    if (of === 'transactions') {
      const status = this.statusOf(String(variables.transactionId));
      const shown = {
        __typename: 'RegularTransaction',
        identifiers: [],
        transactionResult: { status, segments: null }
      };
      return { transactions: status === null ? [] : [shown] };
    }
    if (of !== 'block') return { [of]: null };
    const first = variables.offset !== null && variables.offset !== undefined;
    return {
      block: {
        height: first ? 0 : this.newestBlock.height,
        hash: first ? this.firstBlock : 'bb'.repeat(32),
        protocolVersion: PROTOCOL,
        ledgerParameters: PARAMETERS,
        timestamp: this.newestBlock.time ?? Date.now(),
        zswapEndIndex: this.privateCoinsMade ?? this.privateEvents.length,
        dustCommitmentEndIndex: 0,
        dustGenerationEndIndex: 0,
        dustCommitmentMerkleTreeRoot: NO_DUST,
        dustGenerationMerkleTreeRoot: NO_DUST
      }
    };
  }

  #tellPrivate(from: number, next: (data: Fields) => void): void {
    this.privateEvents.slice(0, this.privateTold).forEach((raw, i) => {
      const id = i + 1;
      if (id >= from)
        next({ zswapLedgerEvents: { id, raw, protocolVersion: PROTOCOL, maxId: this.privateEvents.length } });
    });
  }

  /** Follows one public subscription: every move from the one it asks for on, then how far the chain goes. */
  #follow(from: number, next: (data: Fields) => void): () => void {
    let said = from - 1;
    const tell = (): void => {
      if (!this.tells) return;
      for (const { id, told } of this.#moves)
        if (id > said) {
          said = id;
          next({ unshieldedTransactions: told });
        }
      const highest = this.#moves.length;
      next({
        unshieldedTransactions: {
          type: 'UnshieldedTransactionsProgress',
          highestTransactionId: highest,
          protocolVersion: PROTOCOL
        }
      });
    };
    this.#open.add(tell);
    queueMicrotask(tell);
    return () => this.#open.delete(tell);
  }

  #subscribed({ query, variables }: Asked, next: (data: Fields) => void): (() => void) | 'complete' {
    const of = /\{\s*(\w+)/u.exec(query)?.[1] ?? '';
    this.asked.push({ of, variables });
    if (of === 'zswapLedgerEvents') {
      this.#tellPrivate(Number(variables.id ?? 0), next);
      return () => undefined;
    }
    if (of === 'unshieldedTransactions') return this.#follow(Number(variables.transactionId ?? 0), next);
    return of.startsWith('dust') ? 'complete' : () => undefined;
  }
}
