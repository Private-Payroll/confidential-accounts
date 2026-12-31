/** The chain asked over this wallet's own indexer, with the wallet SDK's own queries. */
import { BlockHash, TransactionStatus } from '@midnightntwrk/wallet-sdk-indexer-client';
import { QueryRunner } from '@midnightntwrk/wallet-sdk-indexer-client/effect';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';

import { INDEXER_HTTP_URL } from '../config.js';
import { answerFromTransactions, type ChainAnswer, type ChainBlock, type ChainReader } from './seen-on-the-chain.js';

/** How long one question may take. The queries set no limit, and one that hangs would hold every question after it. */
const ONE_ANSWER_WITHIN_MS = 10_000;

/** @throws When the indexer has not answered in time, which every reader takes as silence. */
const answeredInTime = <T>(asked: Promise<T>): Promise<T> =>
  withinItsTime(asked, ONE_ANSWER_WITHIN_MS, () => {
    throw new Error('the indexer did not answer in time');
  });

/** One identifier, asked of the indexer as the wallet SDK asks its own one-off queries. */
export async function transactionStatusOnChain(identifier: string): Promise<ChainAnswer> {
  const result = await answeredInTime(
    QueryRunner.runPromise(TransactionStatus, { transactionId: identifier }, { url: INDEXER_HTTP_URL })
  );
  return answerFromTransactions(result.transactions);
}

/** The newest block, asked of the same indexer. */
async function newestBlockOnChain(): Promise<ChainBlock | null> {
  const { block } = await answeredInTime(
    QueryRunner.runPromise(BlockHash, { offset: null }, { url: INDEXER_HTTP_URL })
  );
  return block === null || block === undefined ? null : { height: block.height, time: block.timestamp };
}

/** The hash of the chain's first block, which tells one chain from another of the same name; null when it has none.
 * @throws When the indexer does not answer. */
export async function firstBlockHash(): Promise<string | null> {
  const { block } = await answeredInTime(
    QueryRunner.runPromise(BlockHash, { offset: { height: 0 } }, { url: INDEXER_HTTP_URL })
  );
  return block?.hash ?? null;
}

/** How many private coins the chain had ever made at its newest block, or null when it names no block.
 * @throws When the indexer does not answer. */
export async function privateCoinsMade(): Promise<bigint | null> {
  const { block } = await answeredInTime(
    QueryRunner.runPromise(BlockHash, { offset: null }, { url: INDEXER_HTTP_URL })
  );
  return block === null || block === undefined ? null : BigInt(block.zswapEndIndex);
}

/** The live chain, over this wallet's own indexer. */
export const liveChain: ChainReader = { status: transactionStatusOnChain, newestBlock: newestBlockOnChain };
