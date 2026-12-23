/** The company account on a test's chain: its state as the indexer hands it over, the account's own reader of that state, and its calls built with no proof. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import * as Ledger from '@midnightntwrk/ledger-v9';
import { pureCircuits } from 'vaults-contracts/account';
import { toHex } from 'vaults-core/core/crypto.js';
import { NO_KEY_FILES } from 'vaults-core/midnight/no-key-files.test-support.js';
import { aCallBuilder, type CallHanded } from 'vaults-core/testing/a-call-builder-that-builds-nothing.js';
import { TEST_SETTINGS } from 'vaults-core/testing/served-state.js';
import { buildGovernedCall, type GovernedCallDeps } from 'vaults-web-shared/governed-call-builder.js';
import type { VaultBuilderClient } from 'vaults-web-shared/vault-worker-client.js';
import { z } from 'zod';

import { anAccountLedger, aReaderOfEachState } from './an-account-ledger-answering-only-what-a-test-hands-it.js';

const STATE = z.object({ anchor: z.string(), lastRecovery: z.string().nullable() });
const base64Of = (s: string): string => Buffer.from(s).toString('base64');

/** The account's state, base64 as the indexer hands it over: its anchor's head, and the head the latest recovery wrote. */
export const accountStateServed = (anchor: string, lastRecovery: string | null): string =>
  base64Of(JSON.stringify({ anchor, lastRecovery }));

/** The account's own reader of such a state: its roles, under the account's own keys for the anchor and the latest recovery. */
export const accountStateReader = (): Pick<GovernedCallDeps, 'accountPure' | 'accountLedger' | 'runtimeState'> => ({
  accountPure: pureCircuits,
  ...aReaderOfEachState((bytes) => {
    const o = STATE.parse(JSON.parse(Buffer.from(bytes).toString()));
    const roles = new Map<string, string>([[toHex(pureCircuits.anchorKey()), o.anchor]]);
    if (o.lastRecovery !== null) roles.set(toHex(pureCircuits.lastRecoveryKey()), o.lastRecovery);
    return anAccountLedger({
      signerRoles: {
        member: (k: Uint8Array) => roles.has(toHex(k)),
        lookup: (k: Uint8Array) => Buffer.from(roles.get(toHex(k))!, 'hex')
      }
    });
  })
});

/** A device's governed call on the test's chain: built by the real builder by `now`, its proof stood in for by its own words. */
export const aGovernedCallInItsOwnWords =
  (now: () => number): VaultBuilderClient['governedCall'] =>
  async (input) => {
    const handed: CallHanded[] = [];
    const deps: GovernedCallDeps = {
      ledger: Ledger,
      runtimeState: { deserialize: () => new ContractState() },
      contracts: aCallBuilder(handed),
      network: TEST_SETTINGS.networkId,
      accountCompiled: 'COMPILED',
      accountZkConfig: NO_KEY_FILES,
      accountPure: pureCircuits,
      accountLedger: () => anAccountLedger({ signerRoles: { member: () => false } }),
      prove: async () => ({ serialize: () => new TextEncoder().encode('proved') }),
      random: (n: number) => new Uint8Array(n).fill(7),
      now
    };
    await buildGovernedCall(deps, {
      ...input,
      chain: { accountState: new Uint8Array(0), parameters: new Uint8Array(0) }
    });
    const words = {
      circuit: handed[0]?.asked.circuitId,
      proposal: input.order.proposal.toLowerCase(),
      by: input.material.signingSecret
    };
    return { tx: base64Of(JSON.stringify(words)) };
  };
