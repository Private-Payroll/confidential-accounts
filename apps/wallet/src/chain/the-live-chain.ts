/** The chain asked over this wallet's own indexer, with the wallet SDK's own queries. */
import { BlockHash, TransactionStatus } from '@midnightntwrk/wallet-sdk-indexer-client';
import { QueryRunner } from '@midnightntwrk/wallet-sdk-indexer-client/effect';
import { withinItsTime } from 'vaults-core/midnight/payer-time.js';

import { INDEXER_HTTP_URL } from '../config.js';
import { answerFromTransactions, type ChainAnswer, type ChainReader } from './seen-on-the-chain.js';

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

/** The newest block's time, asked of the same indexer. */
export async function newestBlockTimeOnChain(): Promise<number | null> {
  const { block } = await answeredInTime(
    QueryRunner.runPromise(BlockHash, { offset: null }, { url: INDEXER_HTTP_URL })
  );
  return block?.timestamp ?? null;
}

/** The live chain, over this wallet's own indexer. */
export const liveChain: ChainReader = { status: transactionStatusOnChain, newestBlockTime: newestBlockTimeOnChain };
