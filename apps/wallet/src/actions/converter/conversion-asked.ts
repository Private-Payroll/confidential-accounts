/** What the screen asks of the wallet's worker for a conversion, and what comes back: plain data, both ways. */
import type { ConversionState } from 'midnight-identity/profile/act-intents-converter';
import type { ConverterRequest } from 'native-token-converter';

import type { shortOf } from '../../chain/balance-refused.js';

export interface ConversionAsk {
  /** The account that pays, and that is paid. */
  readonly account: number;
  /** As it is kept, and never as a page wrote it. */
  readonly request: ConverterRequest;
  /** Only looks for what was sent before, by these ids, which can land until this time, epoch ms. Nothing is sent. */
  readonly look?: { readonly txIds: readonly string[]; readonly landsBy: number };
}

/** Why this wallet paid nothing. `refused`: it would not pay what the transaction asked. `failed`: it
 * could not. */
export type WhyNotPaid = 'declined' | 'not-enough' | 'refused' | 'failed';

/** A conversion that is not known to have landed, as the library tells it. */
export interface ConversionStopped {
  /** The id of this try, once it was kept. */
  readonly txId: string | null;
  /** Whether the transaction of this try was handed to the network. When it was not, nothing holds a copy of it. */
  readonly hasLeft: boolean;
  /** Null where this wallet was not what stopped it. */
  readonly why: WhyNotPaid | null;
  /** The token that is short, and by how much, where the wallet library said so. */
  readonly short: ReturnType<typeof shortOf>;
}

/** What became of a conversion that was sent before. `not-known` is never "did not land". */
export type ConversionLooked = Extract<ConversionState, 'refused' | 'never-landed'> | 'not-known';

export type ConversionAnswer =
  /** The hash of the transaction it landed in; null where the indexer says that it landed and does not show it. */
  { readonly landed: string | null } | { readonly stopped: ConversionStopped } | { readonly looked: ConversionLooked };

/** What the library asks of the kept row of a conversion. */
export type AskedOfTheRow = { readonly wants: 'attempts' } | { readonly wants: 'save'; readonly txId: string };

/** The ids that are kept, or that this conversion was closed or that its record is gone. */
export type RowAnswer = readonly string[] | 'closed' | 'lost';
