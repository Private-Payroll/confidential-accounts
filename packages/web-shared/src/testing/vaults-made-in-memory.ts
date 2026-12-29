/** Where a test's device keeps the vault it makes, in a store of its own. */
import type { RecordsOfOne } from 'midnight-identity/store';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';

import { type VaultMaking, type VaultsMadeHere, vaultsMadeHere } from '../vault-made-here.js';
import { recordsHere } from './records-here.js';

const ME = { wrappingSecret: '4d'.repeat(32) as Hex };

/** One device's kept vaults; the same `records` handed to another press is the same device. */
export const vaultsMadeInMemory = (records: RecordsOfOne = recordsHere()): VaultsMadeHere =>
  vaultsMadeHere(records, ME);

/** What a test's new vault is made with: kept in memory, its deploy held to what the test reads a vault by. */
export const makingInMemory = (
  held: Pick<VaultDeployExpectations, 'startingLedgerOf'> & {
    readonly account: () => string;
    readonly verifierKeys?: () => Promise<ReadonlyMap<string, Uint8Array>>;
    readonly openRounds?: () => Promise<readonly string[]>;
  },
  records: VaultsMadeHere = vaultsMadeInMemory()
): VaultMaking => ({
  records,
  openRounds: held.openRounds ?? (async () => []),
  expected: async (holders) => ({
    account: held.account(),
    holders,
    verifierKeys: (await held.verifierKeys?.()) ?? new Map<string, Uint8Array>(),
    startingLedgerOf: held.startingLedgerOf
  })
});
