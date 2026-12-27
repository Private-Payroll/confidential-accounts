/** Where a test's device keeps the vault it makes, sealed as the browser's own store seals it, in memory. */
import type { Hex } from 'vaults-core/core/crypto.js';
import type { VaultDeployExpectations } from 'vaults-core/wiring/deploy-and-handover-submission.js';

import { inFlightInMemory, type SealedInFlight, sealedOnThisDevice } from '../in-flight-on-this-device.js';
import type { VaultMadeHere, VaultMaking, VaultsMadeHere } from '../vault-made-here.js';

const ME = { signerId: 'ada', wrappingSecret: '4d'.repeat(32) as Hex };

/** One device's kept vaults; the same `kept` handed to another press is the same device. */
export const vaultsMadeInMemory = (kept = new Map<string, SealedInFlight>()): VaultsMadeHere =>
  sealedOnThisDevice<VaultMadeHere>(inFlightInMemory(kept), ME, 'vault-made');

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
