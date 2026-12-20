import { ContractState } from '@midnightntwrk/ledger-v9';

import { publicDataProviderFor } from '../../../../packages/web-shared/src/public-data.js';
import { decodedState } from '../../../../src/midnight/decoded-state.js';
import { owedCreationStep } from '../../../../src/midnight/deferral.js';
import { INDEXER_HTTP_URL, INDEXER_WS_URL } from '../config.js';
import { accountAtOneBlockOver, accountPresenceAt } from './view-doors.js';

/** Where a new company's account stands, read from this wallet's own indexer (`config.ts`), never from the page or the
 * service: its presence, the newest block's time, and its state and the chain's parameters as one block saw them. */
export interface AccountSeen {
  /** The account's state, serialized, and the chain's parameters, serialized, as of one block. */
  readonly state: Uint8Array;
  readonly parameters: Uint8Array;
  /** The creation's first later step not wholly on the account, by its index in the steps; null once it is finished. */
  readonly owed: number | null;
}

export interface CreationChain {
  /** Whether the chain holds a contract at `account`, and the newest block's time in milliseconds. */
  presence(account: string): Promise<{ readonly held: boolean; readonly blockTime: number }>;
  /** The account as one block saw it, or null when the chain holds none there. */
  account(account: string): Promise<AccountSeen | null>;
}

/** The chain as this wallet's own indexer answers it. */
export function liveCreationChain(
  indexer = { indexerUri: INDEXER_HTTP_URL, indexerWsUri: INDEXER_WS_URL }
): CreationChain {
  let reader: ReturnType<typeof publicDataProviderFor> | null = null;
  return {
    presence: async (account) => {
      const seen = await accountPresenceAt(indexer.indexerUri, account);
      return { held: seen.held, blockTime: seen.blockTime };
    },
    account: async (account) => {
      reader ??= publicDataProviderFor(indexer);
      const at = await accountAtOneBlockOver(await reader, account);
      if (at === null) return null;
      /* The read is the states as bytes with the era that wrote them; the circuits on the account are read decoded. */
      return {
        state: at.account.serialize(),
        parameters: at.parameters.serialize(),
        owed: owedStepOf(decodedState(at.account, ContractState))
      };
    }
  };
}

/** The creation's first later step whose circuits are not all on the account's state, read from the circuits' names
 * alone, or null once every one is; the keys are judged where they are signed for, so an unreadable key never stalls it.
 * @throws what listing the state's circuits throws, so an unread account is never taken as one owing its first step */
export function owedStepOf(state: Pick<ContractState, 'operations'>): number | null {
  const names = new Set(state.operations().map((n) => (n instanceof Uint8Array ? new TextDecoder().decode(n) : n)));
  return owedCreationStep((c) => names.has(c));
}
