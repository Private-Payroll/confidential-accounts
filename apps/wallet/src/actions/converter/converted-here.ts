/** The screen's side of a conversion: the wallet's worker makes it, and what is kept of it and the person's yes are here. */
import type { ConversionState } from 'midnight-identity/profile/act-intents-converter';
import type { ConverterRequest } from 'native-token-converter';

import type { Asked, Asker } from '../../chain/wallet-worker-client.js';
import { nameOf } from '../../lib/failure-text.js';
import type {
  AskedOfTheRow,
  ConversionAnswer,
  ConversionAsk,
  ConversionStopped,
  RowAnswer
} from './conversion-asked.js';
import type { ConversionEnding, ConversionsKept, KeptConversion } from './kept.js';

/** What became of a conversion, as its record stands. */
export interface ConversionEnd {
  readonly became: Exclude<ConversionState, 'no-record'>;
  /**
   * The transaction it landed in, where the chain has just shown it. Null otherwise, also for one that landed but is
   * not shown.
   */
  readonly txHash: string | null;
  /** Why this run did not land it, where the library said so. */
  readonly stopped: ConversionStopped | null;
  /** What failed beside that; undefined when nothing did. */
  readonly failure: unknown;
}

/** Who is asked while a conversion is made. */
export interface ConversionAsks {
  /** False from the moment the person or the page has stopped it: nothing leaves after that. */
  readonly stillWanted: () => boolean;
  /** Shows the person the fee, in SPECKs, and is true only on their yes. */
  readonly confirm: (fee: bigint) => Promise<boolean>;
  /**
   * Told just before the payment leaves: from then on it may land. It must not wait for anything, so that nothing can
   * happen in between.
   */
  readonly leaves: () => void;
  /** Told when it did not leave after all. */
  readonly notLeft: () => void;
}

/** The worker's one ask for a conversion. */
export type ConversionDoor = (what: ConversionAsk, asker?: Asker<'conversion'>) => Asked<'conversion'>;

/**
 * Answers what the library asks of the record. "Closed" and "lost" are given as answers; a record that cannot be read
 * throws.
 */
async function answeredFromTheRow(
  kept: ConversionsKept,
  request: ConverterRequest,
  asked: AskedOfTheRow
): Promise<RowAnswer> {
  const { ClosedRequest, LostRequest } = await import('native-token-converter');
  try {
    if (asked.wants === 'save') await kept.save(request, asked.txId);
    return await kept.attempts(request);
  } catch (cause) {
    if (cause instanceof ClosedRequest) return 'closed';
    if (cause instanceof LostRequest) return 'lost';
    throw cause;
  }
}

/** How a conversion stands by its record. If the record is gone or cannot be read, it may still land. */
const asKept = async (kept: ConversionsKept, { request }: KeptConversion): Promise<ConversionEnd['became']> => {
  const here = await kept.at(request).catch((cause: unknown) => {
    console.warn('The record of a conversion could not be read again.', nameOf(cause));
    return null;
  });
  return here?.request.nonce === request.nonce ? (here.ended ?? 'may-still-land') : 'may-still-land';
};

/** Records how a conversion ended. If that fails, the next look finds the end again. */
const written = (closed: Promise<boolean>): Promise<boolean> =>
  closed.catch((cause: unknown) => {
    console.warn('The end of a conversion could not be written down.', nameOf(cause));
    return false;
  });

/**
 * Makes one conversion that `begin` has kept, or sends it again: the chain takes one try of it at the most.
 *
 * @returns What became of it. It does not reject: a conversion that may have left is told as one that may still land.
 */
export async function converted(
  ask: ConversionDoor,
  kept: ConversionsKept,
  conversion: KeptConversion,
  { stillWanted, confirm, leaves, notLeft }: ConversionAsks
): Promise<ConversionEnd> {
  const { account, request, ended } = conversion;
  const nothing = { txHash: null, stopped: null, failure: undefined };
  /* One that landed is sent to the worker again, because only the chain can give its transaction. */
  if (ended !== null && ended !== 'landed') return { ...nothing, became: ended };
  let tried: string | null = null;
  let mayHaveLeft = false;
  const answer = await ask(
    { account, request },
    {
      stillWanted,
      questions: {
        'conversion-row': async (asked) => {
          if (asked.wants === 'save') {
            if (!stillWanted()) throw new Error('this conversion was stopped');
            tried = asked.txId;
          }
          return answeredFromTheRow(kept, request, asked);
        },
        fee: async (fee) => stillWanted() && (await confirm(fee)),
        leave: async () => {
          mayHaveLeft = true;
          leaves();
          return null;
        },
        'not-left': async () => {
          mayHaveLeft = false;
          notLeft();
          return null;
        }
      }
    }
  ).answer.catch((failure: unknown) => ({ failure }));
  if ('landed' in answer) {
    const ids = await kept.attempts(request).catch(() => {
      /* Its record is read again below, by whoever closes it. */
      return [];
    });
    await written(kept.over(request, ids, 'landed'));
    return { ...nothing, became: 'landed', txHash: answer.landed };
  }
  const stopped = 'stopped' in answer ? answer.stopped : null;
  /*
   * The worker says whether the payment left. If it ended without saying, the payment counts as left only if the worker
   * had already asked to let it leave.
   */
  if (!(stopped?.hasLeft ?? mayHaveLeft)) await written(kept.notSent(request, stopped?.txId ?? tried));
  return {
    ...nothing,
    became: await asKept(kept, conversion),
    stopped,
    failure: 'failure' in answer ? answer.failure : undefined
  };
}

/** What an answer to a look says of how the conversion ended, or null while nobody can tell. */
const endingIn = (answer: ConversionAnswer): ConversionEnding | null => {
  if ('landed' in answer) return 'landed';
  return 'looked' in answer && answer.looked !== 'not-known' ? answer.looked : null;
};

/**
 * Looks for a conversion that is kept and still open, and closes it once the chain has shown how it ended. Nothing is sent.
 *
 * @param isForItsTransaction Also asks for one that landed, since the network alone names its transaction.
 * @throws what kept the wallet from looking, which says nothing of the conversion
 */
export async function lookedFor(
  ask: ConversionDoor,
  kept: ConversionsKept,
  conversion: KeptConversion,
  { isForItsTransaction = false }: { readonly isForItsTransaction?: boolean } = {}
): Promise<ConversionEnd> {
  const { account, request, txIds, landsBy } = conversion;
  const end = { txHash: null, stopped: null, failure: undefined };
  if (conversion.ended !== null && !(isForItsTransaction && conversion.ended === 'landed'))
    return { ...end, became: conversion.ended };
  if (landsBy === null) {
    await written(kept.notSent(request, null));
    return { ...end, became: await asKept(kept, conversion) };
  }
  const answer = await ask({ account, request, look: { txIds, landsBy } }).answer;
  const ending = endingIn(answer);
  if (ending === null) return { ...end, became: 'may-still-land' };
  await written(kept.over(request, txIds, ending));
  if ('landed' in answer) return { ...end, became: 'landed', txHash: answer.landed };
  return { ...end, became: await asKept(kept, conversion) };
}
