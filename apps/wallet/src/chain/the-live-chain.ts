/** The chain asked over this wallet's own indexer, with the wallet SDK's own queries. */
import { BlockHash, TransactionStatus } from '@midnightntwrk/wallet-sdk-indexer-client';
import { QueryRunner } from '@midnightntwrk/wallet-sdk-indexer-client/effect';

import { INDEXER_HTTP_URL } from '../config.js';
import { answerFromTransactions, type ChainAnswer, type ChainReader } from './seen-on-the-chain.js';

/** One identifier, asked of the indexer as the wallet SDK asks its own one-off queries. */
export async function transactionStatusOnChain(identifier: string): Promise<ChainAnswer> {
  const result = await QueryRunner.runPromise(
    TransactionStatus,
    { transactionId: identifier },
    { url: INDEXER_HTTP_URL }
  );
  return answerFromTransactions(result.transactions);
}

/** The newest block's time, asked of the same indexer. */
export async function newestBlockTimeOnChain(): Promise<number | null> {
  const { block } = await QueryRunner.runPromise(BlockHash, { offset: null }, { url: INDEXER_HTTP_URL });
  return block?.timestamp ?? null;
}

/** The live chain, over this wallet's own indexer. */
export const liveChain: ChainReader = { status: transactionStatusOnChain, newestBlockTime: newestBlockTimeOnChain };
