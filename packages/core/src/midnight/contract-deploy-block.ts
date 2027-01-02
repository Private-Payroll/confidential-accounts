/**
 * The hash of the block a contract was deployed in, from the first action in its history. A state read there is the
 * state at the block's end, whatever else it did to the contract: the indexer keeps one state per block.
 */
import { bare, HEX64 } from '../core/crypto.js';
import { everyActionOf, type ListWording } from './contract-actions.js';
import { type IndexerSocket, theGlobalSocket } from './indexer-queries.js';

const FIELDS =
  '{ __typename transaction { block { hash } ... on RegularTransaction { transactionResult { status } } } }';

const WORDING: ListWording = {
  stoppedShort: (why) => `the indexer did not say which block this contract was made in (${why}). Read again.`,
  cannotOpen: (url, cause) =>
    `the indexer's subscription at ${url} could not be opened (${cause instanceof Error ? cause.message : String(cause)}).`,
  listUnaskable: (said) => `the indexer will not take the question for the block this contract was made in: ${said}.`,
  listRefused: (said) => `the indexer refused the question for the block this contract was made in: ${said}.`
};

/**
 * The hash of the block that holds the deploy of `address`. A failed deploy made nothing, so it is skipped. @throws
 * when the first action that did not fail is not a deploy, or the indexer does not answer within `timeoutMs`
 */
export async function deployBlockOf(
  indexerWsUrl: string,
  address: string,
  timeoutMs: number,
  open: (url: string, protocol: string) => IndexerSocket = theGlobalSocket
): Promise<string> {
  const [hash] = await everyActionOf<string>(
    open,
    indexerWsUrl,
    address,
    FIELDS,
    timeoutMs,
    WORDING,
    (action, step) => {
      if (action?.transaction?.transactionResult?.status === 'FAILURE') return;
      if (action?.__typename !== 'ContractDeploy') {
        step.short('its first action is not a deploy');
        return;
      }
      const block = action.transaction?.block;
      const named: unknown = block !== undefined && 'hash' in block ? block.hash : undefined;
      const madeIn = typeof named === 'string' ? bare(named) : '';
      if (HEX64.test(madeIn)) step.finish([madeIn]);
      else step.short('its deploy names no block');
    }
  );
  if (hash === undefined) throw new Error(WORDING.stoppedShort('it named none', 0));
  return hash;
}
