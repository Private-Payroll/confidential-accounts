/** What became of a conversion that may have been sent before, asked of the chain and of nothing else. */
import { Transaction } from '@midnightntwrk/ledger-v9';
import type { FinalizedTxRead } from '@midnightntwrk/midnight-js-types';
import type { ConverterProviders, ConverterRequest } from 'native-token-converter';
import { canNoLongerLand } from 'vaults-core/midnight/intent-lifetime.js';

import { type ChainReader, ownPartOf } from '../../chain/seen-on-the-chain.js';
import type { ConversionAnswer, ConversionLooked } from './conversion-asked.js';

/**
 * How long to wait for the indexer to show a transaction the chain says is there, in milliseconds. It is short because
 * a person is waiting, and it adds only the hash and which part of the transaction the call ran in.
 */
const SHOWN_WITHIN_MS = 5_000;

/**
 * The part of the transaction that holds the conversion's call, or undefined where the call is not shown. Only that
 * part is given: with the always-run part beside it, `ownPartOf` gives no answer for a call that failed.
 */
function partOfTheCall({ era, tx }: FinalizedTxRead, converter: string): readonly number[] | undefined {
  if (era !== 'v9') return undefined;
  for (const [segment, { actions }] of tx.deserialize({ v9: Transaction }).intents ?? [])
    for (const action of actions)
      if ('entryPoint' in action && action.address === converter)
        return [action.fallibleTranscript === undefined ? 0 : segment];
  return undefined;
}

/**
 * Looks for one conversion under every id it was given.
 *
 * @param look The ids kept for it, and until when any of them can land, epoch ms.
 * @returns `never-landed` and, for a transaction refused whole, `refused` only when a block past that time was read before the
 *   chain was asked: until then its bytes can still be applied. Silence is never read as an answer.
 */
export async function whatBecameOfIt(
  { publicDataProvider }: Pick<ConverterProviders, 'publicDataProvider'>,
  chain: ChainReader,
  { converter }: Pick<ConverterRequest, 'converter'>,
  { txIds, landsBy }: { readonly txIds: readonly string[]; readonly landsBy: number }
): Promise<ConversionAnswer> {
  const block = await chain.newestBlock().catch(() => {
    /* A block that is not read leaves its time unjudged: what is found below still tells how it ended. */
    return null;
  });
  const isPast = block !== null && canNoLongerLand(landsBy, block.time);

  /* An id belongs to this conversion's call alone, so what the chain says of the id is about this conversion. */
  const endOf = async (id: string): Promise<{ readonly landed: string | null } | ConversionLooked> => {
    const said = await chain.status(id).catch(() => {
      /* Silence says nothing of the chain. */
      return null;
    });
    if (said === null) return 'not-known';
    if (!said.found) return isPast ? 'never-landed' : 'not-known';
    if (said.status === 'FAILURE') return isPast ? 'refused' : 'not-known';
    const shown = await publicDataProvider.watchForTxData(id, { maxWaitMs: SHOWN_WITHIN_MS }).catch(() => {
      /* If the transaction is not shown, what the chain said still holds; only the part the call ran in is unknown. */
      return null;
    });
    /*
     * The record shown may be of an earlier failed inclusion of the same transaction, so only its bytes and its hash
     * are used.
     */
    const part = ownPartOf(said, shown === null ? undefined : partOfTheCall(shown, converter));
    if (part === 'landed') return { landed: shown?.txHash ?? null };
    return part === 'failed' ? 'refused' : 'not-known';
  };
  const ends = await Promise.all(txIds.map(endOf));
  const landed = ends.find((end) => typeof end === 'object');
  if (landed !== undefined) return landed;
  if (ends.includes('not-known') || ends.length === 0) return { looked: 'not-known' };
  return { looked: ends.includes('refused') ? 'refused' : 'never-landed' };
}
