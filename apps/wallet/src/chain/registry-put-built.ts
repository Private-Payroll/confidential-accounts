/** Builds and proves one write to a private registry on this device, and reads what it holds; no seed is read here. */
import type * as Runtime from '@midnight-ntwrk/compact-runtime';
import type { ZKConfigProvider } from '@midnightntwrk/midnight-js-types';
import type * as Registry from 'vaults-contracts/registry';
import { type ContractCalls, SPENDS_NO_COIN } from 'vaults-core/midnight/contract-calls.js';
import { REGISTRY_PUT } from 'vaults-core/wiring/registry-call-checks.js';
import { throwawayKeys, type VaultBuilderDeps } from 'vaults-web-shared/vault-builder.js';

/** The registry as this build compiled it, for its write and its reads. */
export interface RegistryParts {
  readonly compiled: unknown;
  readonly zkConfig: ZKConfigProvider<string>;
  readonly ledger: typeof Registry.ledger;
  readonly contractState: typeof Runtime.ContractState;
}

/** What the write is built with: the call builder, the network the ask names, the prover and the registry. */
export type RegistryBuildingDeps = Pick<VaultBuilderDeps, 'ledger' | 'random' | 'prove'> & {
  readonly contracts: Pick<ContractCalls, 'buildCall'>;
  readonly network: string;
  readonly registry: RegistryParts;
};

/** The registry's write of `value` at `tag`, proved: the transaction's bytes. */
export async function registryPutBuilt(
  d: RegistryBuildingDeps,
  ask: {
    readonly registry: string;
    readonly tag: Uint8Array;
    readonly value: Uint8Array;
    readonly state: Uint8Array;
    readonly parameters: Uint8Array;
  }
): Promise<Uint8Array> {
  const keys = throwawayKeys(d);
  const built = await d.contracts.buildCall(
    d.registry.zkConfig,
    {
      compiledContract: d.registry.compiled,
      circuitId: REGISTRY_PUT,
      contractAddress: ask.registry,
      coinPublicKey: keys.coinPublicKey,
      network: d.network,
      read: { contract: ask.state, zswap: SPENDS_NO_COIN, parameters: ask.parameters },
      args: [ask.tag, ask.value]
    },
    keys.encryptionPublicKey
  );
  return (await d.prove(built.private.unprovenTx, REGISTRY_PUT)).serialize();
}

/** What the registry, in `state`, holds at each of `tags`, in order: the value, or null for a tag it does not hold. */
export function registryValuesAt(
  registry: Pick<RegistryParts, 'ledger' | 'contractState'>,
  state: Uint8Array,
  tags: readonly Uint8Array[]
): (Uint8Array | null)[] {
  const entries = registry.ledger(registry.contractState.deserialize(state).data).entries;
  return tags.map((t) => (entries.member(t) ? entries.lookup(t) : null));
}
