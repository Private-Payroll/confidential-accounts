/** A chain of one owner's DUST, built by the ledger itself, and what an indexer says of it, which can keep spends back. */
import {
  addressFromKey,
  type Bindingish,
  ClaimRewardsTransaction,
  DustActions,
  DustLocalState,
  DustRegistration,
  type DustSecretKey,
  type DustSpend,
  DustStateMerkleTreeCollapsedUpdate,
  type Event as LedgerEvent,
  Intent,
  LedgerState,
  type PreProof,
  type Proofish,
  type QualifiedDustOutput,
  sampleIntentHash,
  sampleSigningKey,
  type SignatureEnabled,
  SignatureErased,
  signatureVerifyingKey,
  type Signaturish,
  Transaction,
  TransactionContext,
  type UnprovenTransaction,
  WellFormedStrictness
} from '@midnightntwrk/ledger-v9';
import { DefaultForkSchedule } from '@midnightntwrk/wallet-sdk';
import { DustAddress, ScaleBigInt } from '@midnightntwrk/wallet-sdk/address-format';

import type { Asked } from './an-indexer-over-its-socket.test-support.js';

/** The network the chain and its owner's wallet name. */
export const DUST_NETWORK = 'undeployed';
const BLOCK_SECONDS = 6;
const NIGHT_EACH = 5_000_000_000n;
const FEE = 1_000_000n;
const HASH = 'ab'.repeat(32);
const PROTOCOL_VERSION = Number(DefaultForkSchedule.v9);

const hex = (thing: { serialize(): Uint8Array }): string => Buffer.from(thing.serialize()).toString('hex');
const littleEndian = (n: bigint): string =>
  Buffer.from(n.toString(16).padStart(64, '0'), 'hex').reverse().toString('hex');
const rootHex = (root: bigint | undefined): string | null =>
  root === undefined ? null : Buffer.from(ScaleBigInt.encode(root)).toString('hex');

/** Nothing here is signed or proved, and the ledger is told to ask for neither. */
export const askingForNoProof = (): WellFormedStrictness =>
  Object.assign(new WellFormedStrictness(), {
    enforceBalancing: false,
    verifyNativeProofs: false,
    verifyContractProofs: false,
    enforceLimits: false,
    verifySignatures: false
  });

/** A transaction in a block, as the indexer files it. */
interface Landed {
  readonly height: number;
  readonly id: number;
  readonly hash: string;
  readonly events: readonly LedgerEvent[];
}

/** The chain whose one DUST owner holds `key`, begun with that owner's NIGHT registered and no DUST yet. */
export function aDustChain(key: DustSecretKey) {
  const nightKey = signatureVerifyingKey(sampleSigningKey());
  const began = Math.floor(Date.now() / 1000) - 24 * 3600;
  const landed: Landed[] = [];
  const grants: { readonly coin: QualifiedDustOutput; readonly night: bigint; readonly from: Landed }[] = [];
  let ledger = LedgerState.blank(DUST_NETWORK);
  let owned = new DustLocalState(ledger.parameters.dust);
  let height = 1;
  const now = () => new Date((began + height * BLOCK_SECONDS) * 1000);

  /** The next block, holding this transaction. */
  const land = (tx: Transaction<Signaturish, Proofish, Bindingish>): Landed => {
    height += 1;
    const seconds = BigInt(now().getTime() / 1000);
    const context = new TransactionContext(ledger, {
      secondsSinceEpoch: seconds,
      secondsSinceEpochErr: 0,
      parentBlockHash: HASH,
      lastBlockTime: seconds - BigInt(BLOCK_SECONDS)
    });
    const [next, result] = ledger.apply(tx.wellFormed(ledger, askingForNoProof(), now()), context);
    if (result.type !== 'success') throw new Error(`the ledger refused it: ${String(result.error)}`);
    ledger = next.postBlockUpdate(now());
    owned = owned.replayEvents(key, result.events);
    const hash = result.events[0]?.source.transactionHash ?? HASH;
    const inIt = { height, id: landed.length + 1, hash, events: result.events };
    landed.push(inIt);
    return inIt;
  };
  const withDust = (
    ctime: Date,
    spends: DustSpend<PreProof>[],
    registrations: DustRegistration<SignatureEnabled>[]
  ) => {
    const intent = Intent.new(new Date(ctime.getTime() + 3_600_000));
    intent.dustActions = new DustActions('signature', 'pre-proof', ctime, spends, registrations);
    return Transaction.fromParts(DUST_NETWORK, undefined, undefined, intent);
  };
  const erased = new SignatureErased();
  land(withDust(now(), [], [new DustRegistration('signature', nightKey, key.publicKey, 0n)]).eraseProofs());

  const newest = () => ({
    height,
    hash: HASH,
    protocolVersion: PROTOCOL_VERSION,
    ledgerParameters: hex(ledger.parameters),
    timestamp: now().getTime(),
    zswapEndIndex: 0,
    dustCommitmentEndIndex: Number(owned.commitmentTreeFirstFree),
    dustGenerationEndIndex: Number(owned.generatingTreeFirstFree),
    dustCommitmentMerkleTreeRoot: rootHex(owned.commitmentTreeRoot()),
    dustGenerationMerkleTreeRoot: rootHex(owned.generatingTreeRoot())
  });
  const generations = () =>
    grants.map(({ coin, night, from }, at) => ({
      dustGenerations: {
        __typename: 'DustGenerationsItem',
        commitmentMtIndex: Number(coin.mtIndex),
        generationMtIndex: at,
        owner: new DustAddress(key.publicKey).hexString,
        value: String(night),
        initialValue: String(coin.initialValue),
        backingNight: coin.backingNight,
        ctime: coin.ctime.getTime() / 1000,
        transactionId: from.id,
        transactionHash: from.hash,
        collapsedMerkleTree: null
      }
    }));
  const spendsAsked = (variables: Asked['variables']) => {
    const prefixes = [variables.nullifierLeBytesPrefixes].flat().map(String);
    return landed
      .filter((tx) => tx.height >= Number(variables.fromBlock) && tx.height <= Number(variables.toBlock))
      .flatMap((tx) =>
        tx.events.flatMap(({ content }) => {
          if (!('nullifier' in content) || typeof content.nullifier !== 'bigint' || !('commitment' in content))
            return [];
          const nullifierLeBytes = littleEndian(content.nullifier);
          if (!prefixes.some((prefix) => nullifierLeBytes.startsWith(prefix))) return [];
          return [
            {
              dustNullifierTransactions: {
                nullifierLeBytes,
                commitmentLeBytes: littleEndian(BigInt(String(content.commitment))),
                transactionId: tx.id,
                transactionHash: tx.hash,
                blockHeight: tx.height,
                blockHash: HASH,
                transaction: {
                  __typename: 'RegularTransaction',
                  block: { protocolVersion: PROTOCOL_VERSION, ledgerParameters: hex(ledger.parameters) },
                  id: tx.id,
                  hash: tx.hash,
                  dustLedgerEvents: tx.events.map((event, id) => ({
                    id,
                    raw: hex(event),
                    maxId: id,
                    protocolVersion: PROTOCOL_VERSION
                  })),
                  zswapLedgerEvents: []
                }
              }
            }
          ];
        })
      );
  };

  const chain = {
    /** While true, the indexer says nothing of any spend. */
    hidesSpends: false,
    height: () => height,
    coins: () => owned.utxos,
    /** Blocks with nothing in them. */
    empty: (blocks = 1): void => {
      height += blocks;
      ledger = ledger.postBlockUpdate(now());
    },
    /** NIGHT comes to the owner, and with it the DUST coin answered, worth nothing yet. */
    grant: (): QualifiedDustOutput => {
      const held = new Set(owned.utxos.map((coin) => coin.nonce));
      ledger = ledger.testingDistributeNight(addressFromKey(nightKey), NIGHT_EACH, now());
      const claim = new ClaimRewardsTransaction(
        erased.instance,
        DUST_NETWORK,
        NIGHT_EACH,
        nightKey,
        sampleIntentHash(),
        erased
      );
      const from = land(Transaction.fromRewards(claim).eraseProofs());
      const coin = owned.utxos.find(({ nonce }) => !held.has(nonce));
      if (coin === undefined) throw new Error('no DUST came of the NIGHT');
      grants.push({ coin, night: NIGHT_EACH, from });
      return coin;
    },
    /** A fee the owner makes from this coin, or from the first, not proved and in no block. */
    feeFrom: (coin: QualifiedDustOutput | undefined = owned.utxos[0]): UnprovenTransaction => {
      if (coin === undefined) throw new Error('there is no DUST to pay from');
      const at = now();
      return withDust(at, [owned.spend(key, coin, FEE, at)[1]], []);
    },
    /** That fee in the next block, where its change comes back. */
    payFrom: (coin?: QualifiedDustOutput): void => {
      land(chain.feeFrom(coin).eraseProofs());
    },
    /** What the indexer answers a query with. */
    answers: ({ query, variables }: Asked): Record<string, unknown> => {
      if (/\btransactions\b/u.test(query)) return { transactions: [] };
      if (!query.includes('dustCommitmentMerkleTreeUpdate')) return { block: newest() };
      const [start, end] = [Number(variables.startIndex), Number(variables.endIndex)];
      const update = DustStateMerkleTreeCollapsedUpdate.newFromCommitmentTree(
        ledger.dust.utxo,
        BigInt(start),
        BigInt(end)
      );
      return {
        dustCommitmentMerkleTreeUpdate: {
          startIndex: start,
          endIndex: end,
          update: hex(update),
          protocolVersion: PROTOCOL_VERSION
        }
      };
    },
    /** What the indexer tells a subscription before it ends. */
    tells: ({ query, variables }: Asked): readonly Record<string, unknown>[] => {
      if (!query.includes('dustNullifierTransactions')) return generations();
      return chain.hidesSpends ? [] : spendsAsked(variables);
    }
  };

  return chain;
}
