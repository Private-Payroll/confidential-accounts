import { join } from 'node:path';

import type { ContractState } from '@midnight-ntwrk/compact-runtime';
import { vaultsInAccountState } from 'midnight-identity/profile/account-state';
import { buildCreationInsert } from 'midnight-identity/profile/contract-keys';
import { newestManifestOf } from 'midnight-identity/wallet/released-versions';
import { fromHex } from 'vaults-core/core/crypto.js';
import type { AccountOpeningRecord } from 'vaults-core/core/types.js';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { asThisRuntimeReadsIt, contractStateAt } from 'vaults-core/midnight/contract-state-at.js';
import { CREATION_STEPS, FIRST_STEP_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { foundingSealIn } from 'vaults-core/midnight/founding-seal.js';
import { heldStateFromTheStart } from 'vaults-core/midnight/held-from-the-start.js';
import { indexerTransactionsByIdentifier } from 'vaults-core/midnight/indexer-queries.js';
import { PAIR_NETWORK } from 'vaults-core/midnight/network.js';
import { accountAtOneBlockOver, accountCallChainOf } from 'vaults-core/midnight/one-block-read.js';
import { publicDataProviderAt } from 'vaults-core/midnight/providers.js';
import { serializedOf } from 'vaults-core/midnight/serialized-bytes.js';
import { isSignatureKind } from 'vaults-core/midnight/signature-kind.js';
import { startingLedgerFrom } from 'vaults-core/midnight/vault-circuits.js';
import { accountVerifierKeysIn } from 'vaults-core/midnight/verifier-keys.js';

import type { VaultChain } from './company-vaults.js';

/** A state the chain served, as bytes: it is outside input, so it is checked before anything reads it. */
export const servedStateBytes = (state: unknown): Uint8Array => {
  const bytes = serializedOf(state);
  if (bytes === null) throw new Error('this state cannot be serialized to bytes');
  return bytes;
};

/** A served state read as this build's contract runtime reads it, whichever reader served it. */
const asRuntime = (state: unknown): ContractState => {
  const bytes = servedStateBytes(state);
  return asThisRuntimeReadsIt({ serialize: () => bytes });
};

/** The verifier key compiled for `circuit`, or a refusal naming the circuit that has none. */
const keyOf = (all: ReadonlyMap<string, Uint8Array>, circuit: string): Uint8Array => {
  const key = all.get(circuit);
  if (key === undefined) throw new Error(`no verifier key was compiled for the circuit ${circuit}`);
  return key;
};

/** What the company-vault routes read from the indexer this deployment names, each vault state read through its compiled ledger. */
export async function vaultChainFromTheIndexer(indexer: { url: string; wsUrl: string }): Promise<VaultChain> {
  const [provider, vault, accountContract] = await Promise.all([
    publicDataProviderAt({ indexerUrl: indexer.url, indexerWsUrl: indexer.wsUrl }),
    import('vaults-contracts/vault'),
    import('vaults-contracts/account')
  ]);
  const transactions = indexerTransactionsByIdentifier(indexer.url);
  const readLedger = (state: unknown) => vault.ledger(asRuntime(state).data);
  return {
    /* Decoded with this build's runtime: the provider serves bytes with the era that wrote them, and the authority is read off the decoded state. */
    contractState: async (address) => contractStateAt(provider, address),
    landed: async (identifiers) => {
      for (const identifier of identifiers) if ((await transactions.byIdentifier(identifier)).length > 0) return true;
      return false;
    },
    accountVaults: async (address) => {
      let state: ContractState | null;
      try {
        state = await contractStateAt(provider, address);
      } catch (e) {
        throw new Error(
          `the chain could not be asked which vaults the company's account lists: ${e instanceof Error ? e.message : String(e)}`,
          { cause: e }
        );
      }
      if (state === null) throw new Error("the chain does not hold the company's account, so it lists no vaults.");
      return vaultsInAccountState(accountContract.ledger(state.data));
    },
    startingLedgerOf: (state) => {
      const ledger = readLedger(state);
      if (!(ledger.account.bytes instanceof Uint8Array) || ledger.account.bytes.length !== 32)
        throw new Error("not a vault's state");
      return startingLedgerFrom(ledger);
    },
    /* The account alone at one block: a raise or an approval moves no coin, so no commitment tree is handed over. */
    accountCallState: async (account) => accountCallChainOf(await accountAtOneBlockOver(provider, account))
  };
}

/**
 * What this service reads a company's creation against, from this build's artefacts under `root`: the account's state at
 * deploy as the founding device assembles it, the first step's verifying keys, and the second step its wallet signs.
 */
export function accountCreationExpectationsIn(root: string) {
  const keysOf = accountVerifierKeysIn(root);
  const loaded = (async () => {
    const [L, runtime, contracts, account, { compiledAccount }, zk, start, types, providers, modules] =
      await Promise.all([
        import('@midnightntwrk/ledger-v9'),
        import('@midnight-ntwrk/compact-runtime'),
        import('@midnightntwrk/midnight-js-contracts'),
        import('vaults-contracts/account'),
        import('vaults-contracts/account/compiled'),
        import('@midnightntwrk/midnight-js-node-zk-config-provider'),
        import('vaults-core/midnight/account-start.js'),
        import('@midnightntwrk/midnight-js-types'),
        import('vaults-core/midnight/providers.js'),
        import('vaults-core/midnight/contract-modules.js')
      ]);
    return {
      L,
      runtime,
      start,
      account,
      contracts: contractCallsOf({
        contracts,
        types,
        ledger: L,
        ContractState: runtime.ContractState,
        settingsFor: providers.transactionSettingsFor,
        accountModuleFor: modules.accountModuleFor
      }),
      compiled: compiledAccount,
      zkConfig: new zk.NodeZkConfigProvider(join(root, 'contracts', 'managed'), {
        expectedManifestHash: newestManifestOf('account')
      })
    };
  })();
  loaded.catch(() => {
    /* asked again by each caller, which then says why */
  });
  return {
    async stateOf(opening: AccountOpeningRecord): Promise<Uint8Array> {
      const d = await loaded;
      const state = await heldStateFromTheStart(
        { ledger: d.L, runtimeState: d.runtime.ContractState, contracts: d.contracts, network: PAIR_NETWORK },
        {
          compiled: d.compiled,
          zkConfig: d.zkConfig,
          args: d.start.accountConstructorArgs({
            foundingLeaf: opening.foundingLeaf,
            label: opening.companyLabel,
            payKeyCommitment: opening.payKeyCommitment
          }),
          circuits: FIRST_STEP_CIRCUITS,
          holders: {
            committee: [{ tag: opening.foundingKey.tag, value: opening.foundingKey.value.toLowerCase() }],
            threshold: 1
          }
        }
      );
      return state.serialize();
    },
    async firstKeys(): Promise<ReadonlyMap<string, Uint8Array>> {
      const all = await keysOf();
      return new Map(FIRST_STEP_CIRCUITS.map((c): [string, Uint8Array] => [c, keyOf(all, c)]));
    },
    async allKeys(circuits: readonly string[]): Promise<ReadonlyMap<string, Uint8Array>> {
      return keysOf(circuits);
    },
    async foundingSealed(state: unknown, foundingLeaf: string): Promise<boolean> {
      const { account } = await loaded;
      const fields = account.ledger(asRuntime(state).data);
      return foundingSealIn(fields, fromHex(foundingLeaf), account.pureCircuits.retiredSeatKeyOf).sealed;
    },
    async insertDataToSign(account: string, step: number): Promise<Uint8Array> {
      const d = await loaded;
      const all = await keysOf();
      const { update } = buildCreationInsert(d.L, {
        address: account,
        step,
        onChain: CREATION_STEPS.slice(0, step).flat(),
        keys: new Map((CREATION_STEPS[step] ?? []).map((c): [string, Uint8Array] => [c, keyOf(all, c)])),
        steps: CREATION_STEPS
      });
      return update.dataToSign;
    },
    async verifier(): Promise<
      (key: { tag: string; value: string }, data: Uint8Array, signature: { tag: string; value: string }) => boolean
    > {
      const { L } = await loaded;
      return (key, data, signature) => {
        if (!isSignatureKind(key.tag) || !isSignatureKind(signature.tag)) return false;
        try {
          return L.verifySignature({ tag: key.tag, value: key.value }, data, {
            tag: signature.tag,
            value: signature.value
          });
        } catch {
          return false; /* a key or signature the ledger cannot read verifies nothing */
        }
      };
    }
  };
}
