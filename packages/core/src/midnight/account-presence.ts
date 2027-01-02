/** Whether an indexer holds the company's account, read with the newest block it names. */
import { askIndexer, READ_BOUND_MS } from './indexer-asked.js';

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

/** What one read of the indexer says of an address: held or not, and the newest block's height and time (ms) as it names them. */
export interface AccountPresence {
  readonly held: boolean;
  readonly blockHeight: number;
  readonly blockTime: number;
}

/**
 * Whether the indexer holds a contract at an address, with the chain's own time. `held: false` is given only when the
 * answer names a block and a null contract; a refusal, an error, a missing block or any other shape throws.
 */
export async function accountPresenceAt(
  indexerUri: string,
  account: string,
  signal: AbortSignal = AbortSignal.timeout(READ_BOUND_MS),
  fetcher?: typeof fetch
): Promise<AccountPresence> {
  const data = await askIndexer<{
    block?: { height?: unknown; timestamp?: unknown } | null;
    contractAction?: unknown;
  }>(
    indexerUri,
    'query ($a: HexEncoded!) { block { height timestamp } contractAction(address: $a) { __typename } }',
    { a: account },
    signal,
    fetcher
  );
  const block = data?.block;
  const height = block?.height;
  const time = block?.timestamp;
  if (!isSafeInteger(height) || !isSafeInteger(time) || time <= 0)
    throw new Error('the indexer named no newest block.');
  if (data === null || data === undefined || !('contractAction' in data))
    throw new Error('the indexer did not answer for the address.');
  return { held: data.contractAction !== null, blockHeight: height, blockTime: time };
}

/** The newest block the indexer names: its hash, by which a state is read as of it, and its own time, epoch ms. */
export async function newestBlockNamed(
  indexerUri: string,
  signal: AbortSignal = AbortSignal.timeout(READ_BOUND_MS),
  fetcher?: typeof fetch
): Promise<{ readonly hash: string; readonly time: number } | null> {
  const data = await askIndexer<{ block?: { hash?: unknown; timestamp?: unknown } | null }>(
    indexerUri,
    '{ block { hash timestamp } }',
    {},
    signal,
    fetcher
  );
  const block = data?.block;
  if (block === null || block === undefined) return null;
  const { hash, timestamp } = block;
  if (typeof hash !== 'string' || typeof timestamp !== 'number' || !Number.isFinite(timestamp))
    throw new Error('the indexer named a block without its hash and time.');
  return { hash, time: timestamp };
}
