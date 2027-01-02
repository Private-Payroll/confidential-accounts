/** The indexer's newest block, and whether it answers what the paying wallet's DUST read rests on: that read says nothing until it ends. */
import { randomBytes } from 'node:crypto';

import { DustNullifierTransactions } from '@midnightntwrk/wallet-sdk/indexer-client';
import { WsSubscriptionClient } from '@midnightntwrk/wallet-sdk/indexer-client/effect';
import { Effect, Stream } from 'effect';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { READ_AGAIN_BLOCKS } from 'vaults-core/midnight/projections-dust-wallet.js';

/** How the indexer is asked over HTTP: a POST, answered with a body read as JSON. */
type IndexerPost = (url: string, init: RequestInit) => Promise<{ json(): Promise<unknown> }>;

/** The newest block the indexer holds, read now: `fields` of it, by GraphQL over HTTP. */
async function newestBlock(
  indexerHttpUrl: string,
  fields: string,
  post: IndexerPost
): Promise<Readonly<Record<string, unknown>>> {
  const answer = await post(indexerHttpUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: `query { block { ${fields} } }` })
  });
  const held = (of: unknown, name: string): unknown =>
    typeof of === 'object' && of !== null ? Reflect.get(of, name) : undefined;
  const block = held(held(await answer.json(), 'data'), 'block');
  if (typeof block !== 'object' || block === null) throw new Error('the indexer named no newest block');
  return Object.fromEntries(Object.entries(block));
}

/**
 * The height of the newest block the indexer holds, read now: what a DUST view must cover before a fee is paid from it.
 *
 * @throws when the indexer does not answer or names no block
 */
export async function networkHeightAt(indexerHttpUrl: string, post: IndexerPost = fetch): Promise<bigint> {
  const height = (await newestBlock(indexerHttpUrl, 'height', post)).height;
  if (typeof height !== 'number' && typeof height !== 'string') throw new Error('the indexer named no newest block');
  /* A height BigInt cannot read throws here. */
  return BigInt(height);
}

/** The time each question is given. Together they stay under a minute. */
export const ANSWERS_WITHIN = { newestBlockMs: 10_000, dustMs: 45_000 } as const;

/**
 * Searches the newest blocks, as the wallet does on each read, for a DUST spend nobody made. Resolves once the indexer
 * has finished answering.
 */
async function searchedForASpend(indexerWsUrl: string, newest: bigint, ms: number): Promise<void> {
  await DustNullifierTransactions.run({
    nullifierLeBytesPrefixes: [randomBytes(32).toString('hex')],
    fromBlock: Math.max(0, Number(newest) - READ_AGAIN_BLOCKS),
    toBlock: Number(newest)
  }).pipe(
    Stream.runDrain,
    Effect.provide(WsSubscriptionClient.layer({ url: indexerWsUrl })),
    Effect.scoped,
    Effect.timeout(ms),
    Effect.runPromise
  );
}

/**
 * Asks the indexer for its newest block, then where DUST was spent, and notes how long the second took.
 *
 * @throws naming the question that was not answered; nothing has been sent then
 */
export async function refuseAnIndexerThatDoesNotAnswer(
  indexer: { readonly http: string; readonly ws: string },
  note: (line: string) => void,
  within: { readonly newestBlockMs: number; readonly dustMs: number } = ANSWERS_WITHIN
): Promise<void> {
  const post = (url: string, init: RequestInit) =>
    fetch(url, { ...init, signal: AbortSignal.timeout(within.newestBlockMs) });
  let asked = 'which block is the newest';
  try {
    const newest = await networkHeightAt(indexer.http, post);
    asked = 'where DUST was spent';
    const from = Date.now();
    await searchedForASpend(indexer.ws, newest, within.dustMs);
    note(
      `the indexer answers: newest block ${newest}, one search for spent DUST in ${Math.round((Date.now() - from) / 1000)} s`
    );
  } catch (e) {
    throw new Error(
      `the indexer did not answer ${asked}: ${messageOf(e)}.\n` +
        '  The paying wallet reads its DUST from there, so it was not opened and nothing was sent. This is the network,\n' +
        "  the indexer or this machine's access to it, and not the wallet.",
      { cause: e }
    );
  }
}
