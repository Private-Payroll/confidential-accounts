/** One account's wallet made ready to run, from nothing or from everything it was saved with, and written out again. */
import type { FinalizedTx, WalletFacade } from '@midnightntwrk/wallet-sdk';
import { InMemoryTransactionHistoryStorage } from '@midnightntwrk/wallet-sdk';
import { makeDefaultSubmissionService } from '@midnightntwrk/wallet-sdk/capabilities/submission';
import { TransactionLifecycleServiceImpl } from '@midnightntwrk/wallet-sdk/capabilities/transactionLifecycle';
import {
  lifecycleTransactionTraits,
  mergeWalletEntries,
  type WalletEntry,
  WalletEntrySchema
} from '@midnightntwrk/wallet-sdk-facade';
import type { WatchedDust } from 'vaults-core/midnight/projections-dust-wallet.js';

import { type MoneyOf, SHIELDED_CONFIG, walletFor, walletRestoredFrom } from './balance.js';
import { DUST_CONFIG, dustRestoredFrom, dustWalletFor } from './dust.js';
import {
  FACADE_CONFIG,
  facadeOver,
  type FacadeProving,
  type FacadeServiceOverrides,
  failingProving
} from './facade.js';
import type { WalletTexts } from './saved-wallet-state.js';
import { UNSHIELDED_CONFIG, unshieldedRestoredFrom, unshieldedWalletFor } from './unshielded.js';

/** What a running wallet proves with, and the services a test replaces. */
export interface WalletDoors {
  readonly proving?: FacadeProving;
  readonly services?: FacadeServiceOverrides;
}

type History = InMemoryTransactionHistoryStorage<WalletEntry>;

/** A wallet that is not started yet. */
export interface OpenedWallet {
  readonly facade: WalletFacade;
  readonly history: History;
  /** What the library writes of it now. */
  readonly texts: () => Promise<WalletTexts & { readonly dust: string }>;
}

/**
 * Makes one account's wallet ready.
 *
 * @param saved What it was saved with; null for a wallet begun from nothing.
 * @param watched What the reading of its DUST tells.
 * @throws when any one of the texts does not open; whatever did open is stopped first.
 */
export async function openedWallet(
  identity: MoneyOf,
  account: number,
  saved: WalletTexts | null,
  watched: WatchedDust,
  { proving = failingProving, services = {} }: WalletDoors = {}
): Promise<OpenedWallet> {
  const traits = lifecycleTransactionTraits(FACADE_CONFIG.forks.v9);
  const history: History =
    saved === null
      ? new InMemoryTransactionHistoryStorage(WalletEntrySchema, mergeWalletEntries)
      : InMemoryTransactionHistoryStorage.restore(saved.history, WalletEntrySchema, mergeWalletEntries);
  /** How to stop each thing opened so far. The library stops none of them when it fails to make the whole wallet. */
  const opened: (() => Promise<void>)[] = [];
  const noted = async <Part extends { stop(): Promise<void> }>(opening: Part | Promise<Part>): Promise<Part> => {
    const part = await opening;
    opened.push(() => part.stop());
    return part;
  };
  const facade = await facadeOver(
    {
      shielded: ({ txHistoryStorage }) => {
        const configuration = { ...SHIELDED_CONFIG, txHistoryStorage };
        return noted(
          saved === null
            ? walletFor(identity, account, configuration)
            : walletRestoredFrom(saved.shielded, configuration)
        );
      },
      unshielded: ({ txHistoryStorage }) => {
        const configuration = { ...UNSHIELDED_CONFIG, txHistoryStorage };
        return noted(
          saved === null
            ? unshieldedWalletFor(identity, account, configuration)
            : unshieldedRestoredFrom(saved.unshielded, configuration)
        );
      },
      dust: ({ txHistoryStorage }) => {
        const configuration = { ...DUST_CONFIG, txHistoryStorage };
        return noted(
          typeof saved?.dust === 'string'
            ? dustRestoredFrom(saved.dust, configuration, watched)
            : dustWalletFor(identity, account, configuration, watched)
        );
      }
    },
    history,
    proving,
    {
      transactionLifecycleService: (_, { clock }) =>
        noted(
          saved === null
            ? TransactionLifecycleServiceImpl.init({ txTraits: traits, configuration: FACADE_CONFIG, clock })
            : TransactionLifecycleServiceImpl.restore(saved.records, traits, FACADE_CONFIG, clock)
        ),
      ...services,
      submissionService: async (configuration) => {
        const node = await (services.submissionService?.(configuration) ??
          makeDefaultSubmissionService<FinalizedTx>(configuration));
        opened.push(() => node.close());
        return node;
      }
    }
  ).catch(async (cause: unknown) => {
    await Promise.allSettled(opened.map((letGo) => letGo()));
    throw cause;
  });
  return {
    facade,
    history,
    /*
     * The library writes its send records and its history after the wallets have changed, so the wallets are written
     * out first and the records after them.
     */
    texts: async () => {
      const [a, b, c] = await Promise.all([
        facade.shielded.serializeState(),
        facade.unshielded.serializeState(),
        facade.dust.serializeState()
      ]);
      const live = await facade.transactionLifecycleService.serializeState();
      return { shielded: a, unshielded: b, dust: c, records: live, history: await history.serialize() };
    }
  };
}
