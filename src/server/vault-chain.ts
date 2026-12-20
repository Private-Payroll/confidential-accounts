import { join } from 'node:path';

import type { ContractState } from '@midnight-ntwrk/compact-runtime';
import { vaultsInAccountState } from 'midnight-identity/profile/account-state';
import { buildCreationInsert } from 'midnight-identity/profile/contract-keys';
import { newestManifestOf, type ReleasedContract } from 'midnight-identity/wallet/released-versions';

import { contractCallsOf } from '../../packages/web-shared/src/contract-call-built.js';
import {
  accountAtOneBlockOver,
  accountCallChainOf,
  atOneBlockOver,
  payoutChainOf
} from '../../packages/web-shared/src/one-block-read.js';
import { fromHex, type Hex } from '../core/crypto.js';
import type { AccountOpeningRecord } from '../core/types.js';
import { buildCommitteeChange, type PlaceSignature } from '../midnight/company-authority.js';
import { asThisRuntimeReadsIt, contractStateAt } from '../midnight/contract-state-at.js';
import { CREATION_STEPS, DEPLOYED_CIRCUITS, FIRST_STEP_CIRCUITS } from '../midnight/deferral.js';
import { foundingSealIn } from '../midnight/founding-seal.js';
import { heldStateFromTheStart } from '../midnight/held-from-the-start.js';
import type { AuthorityRead } from '../midnight/ledger.js';
import { PAIR_NETWORK } from '../midnight/network.js';
import {
  eventOnTheWire,
  indexerNoteEvents,
  indexerVaultTransactions,
  transactionThatCreatedOutput
} from '../midnight/note-index.js';
import type { MaintenanceAuthorityChoice } from '../midnight/partial-contract.js';
import { publicDataProviderAt } from '../midnight/providers.js';
import { isSignatureKind } from '../midnight/signature-kind.js';
import { startingLedgerFrom } from '../midnight/vault-circuits.js';
import type { Committee } from '../midnight/vault-committee.js';
import { VAULT_CIRCUITS } from '../midnight/vault-contract.js';
import { assertVaultLedgerIsThisBuilds } from '../midnight/vault-ledger-shape.js';
import { vaultOutputHistoryFrom } from '../midnight/vault-output-history.js';
import type { VaultChain } from './company-vaults.js';

/** A state the chain served, as bytes: it is outside input, so it is checked before anything reads it. */
export const servedStateBytes = (state: unknown): Uint8Array => {
  if (typeof state !== 'object' || state === null || !('serialize' in state) || typeof state.serialize !== 'function')
    throw new Error('this state cannot be serialized');
  const bytes: unknown = state.serialize();
  if (!(bytes instanceof Uint8Array)) throw new Error('this state serializes to something other than bytes');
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

const hex = (bytes: Uint8Array): Hex => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** What the company-vault routes read from the indexer this deployment names, each vault state read through its compiled ledger. */
export async function vaultChainFromTheIndexer(indexer: { url: string; wsUrl: string }): Promise<VaultChain> {
  const [provider, vault, accountContract] = await Promise.all([
    publicDataProviderAt({ indexerUrl: indexer.url, indexerWsUrl: indexer.wsUrl }),
    import('../../contracts/managed-vault/contract/index.js'),
    import('../../contracts/managed/contract/index.js')
  ]);
  const events = indexerNoteEvents(indexer.url);
  const readLedger = (state: unknown) => vault.ledger(asRuntime(state).data);
  const vaultTransactions = indexerVaultTransactions(indexer.url, indexer.wsUrl);
  const history = vaultOutputHistoryFrom({ transactions: vaultTransactions, events: indexerNoteEvents(indexer.url) });
  return {
    /* Decoded with this build's runtime: the provider serves bytes with the era that wrote them, and the authority is read off the decoded state. */
    contractState: async (address) => contractStateAt(provider, address),
    serialize: servedStateBytes,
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
    notesOf: (state) => [...readLedger(state).notes].map(hex),
    /* The gate the vault client reads the same notes behind, over the state as the reader above takes it. */
    ledgerIsThisBuilds: (state) => assertVaultLedgerIsThisBuilds(asRuntime(state)),
    startingLedgerOf: (state) => {
      const ledger = readLedger(state);
      if (!(ledger.account.bytes instanceof Uint8Array) || ledger.account.bytes.length !== 32)
        throw new Error("not a vault's state");
      return startingLedgerFrom(ledger);
    },
    everCreated: (address) => history.everCreated(address),
    /* One block for both contracts: the vault's call reads the account in the same circuit, and the chain keeps only a window of
     * past roots a spend may prove against. */
    payoutState: async (address, account) => payoutChainOf(await atOneBlockOver(provider, address, account)),
    /* The account alone at one block: a raise or an approval moves no coin, so no commitment tree is handed over. */
    accountCallState: async (account) => accountCallChainOf(await accountAtOneBlockOver(provider, account)),
    eventsOf: async (transactionHash) => (await events.eventsOf({ hash: transactionHash })).map(eventOnTheWire),
    /* The vault's own transactions, newest first, the same list its history of outputs is read from. */
    createdBy: async (address, commitment) => {
      const found = await transactionThatCreatedOutput(address, commitment, {
        transactions: vaultTransactions,
        events
      });
      return found === null
        ? null
        : { transactionHash: found.transactionHash, events: found.events.map(eventOnTheWire) };
    }
  };
}

/** Reads a compiled contract's verifier keys through its manifest, pinned to the newest release's when that names one. */
function verifierKeyReader(dir: string, contract: ReleasedContract): (circuit: string) => Promise<Uint8Array> {
  const zk = import('@midnightntwrk/midnight-js-node-zk-config-provider').then(
    ({ NodeZkConfigProvider }) =>
      new NodeZkConfigProvider<string>(dir, { expectedManifestHash: newestManifestOf(contract) })
  );
  return async (circuit) => new Uint8Array(await (await zk).getVerifierKey(circuit));
}

/** Every vault circuit's verifying key, read once from this build's own artefacts. */
export function vaultVerifierKeysIn(root: string): () => Promise<ReadonlyMap<string, Uint8Array>> {
  const key = verifierKeyReader(join(root, 'contracts', 'managed-vault'), 'vault');
  let read: Map<string, Uint8Array> | null = null;
  return async () => {
    read ??= new Map(
      await Promise.all(VAULT_CIRCUITS.map(async (c): Promise<[string, Uint8Array]> => [c, await key(c)]))
    );
    return read;
  };
}

/** The company account's verifying keys for `circuits` (its creation's unless named), each read once from this build's
 * own artefacts, so a plug-in's key is read only for a company that holds the plug-ins. */
export function accountVerifierKeysIn(
  root: string
): (circuits?: readonly string[]) => Promise<ReadonlyMap<string, Uint8Array>> {
  const key = verifierKeyReader(join(root, 'contracts', 'managed'), 'account');
  const read = new Map<string, Uint8Array>();
  return async (circuits = DEPLOYED_CIRCUITS) => {
    for (const c of circuits) if (!read.has(c)) read.set(c, await key(c));
    return new Map(circuits.map((c): [string, Uint8Array] => [c, read.get(c)!]));
  };
}

/**
 * What this service reads a company's creation against, from this build's artefacts under `root`: the account's state at
 * deploy as the founding device assembles it, the first step's verifying keys, and the second step its wallet signs.
 */
export function accountCreationExpectationsIn(root: string) {
  const keysOf = accountVerifierKeysIn(root);
  const loaded = (async () => {
    const [L, runtime, contracts, compactJs, account, witnessesModule, zk, start, types, providers, modules] =
      await Promise.all([
        import('@midnightntwrk/ledger-v9'),
        import('@midnight-ntwrk/compact-runtime'),
        import('@midnightntwrk/midnight-js-contracts'),
        import('@midnightntwrk/compact-js'),
        import('../../contracts/managed/contract/index.js'),
        import('../../contracts/src/witnesses.js'),
        import('@midnightntwrk/midnight-js-node-zk-config-provider'),
        import('../../packages/web-shared/src/account-start.js'),
        import('@midnightntwrk/midnight-js-types'),
        import('../midnight/providers.js'),
        import('../midnight/contract-modules.js')
      ]);
    const { CompiledContract } = compactJs;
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
      compiled: CompiledContract.make('ConfidentialAccount', account.Contract).pipe(
        CompiledContract.withWitnesses(witnessesModule.witnesses)
      ),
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

/** The public half of this deployment's temporary account key, or `undefined` when it keeps none. */
export async function accountTemporaryVerifyingKey(
  choice: MaintenanceAuthorityChoice | undefined
): Promise<{ tag: string; value: string } | undefined> {
  if (choice === undefined || choice.kind !== 'single-key') return undefined;
  const L = await import('@midnightntwrk/ledger-v9');
  const { tag, value } = choice.signingKey;
  if (!isSignatureKind(tag)) throw new Error(`the temporary account key is of no kind the ledger signs with: ${tag}`);
  const vk = L.signatureVerifyingKey({ tag, value });
  return { tag: vk.tag, value: vk.value };
}

/** A proving provider for a transaction that calls no circuit: it is never asked, and says so if it is. */
const neverAsked = {
  check: async () => {
    throw new Error("a change to a contract's rules calls no circuit, and a circuit was asked to be checked");
  },
  prove: async () => {
    throw new Error("a change to a contract's rules calls no circuit, and a circuit was asked to be proved");
  },
  lookupKey: async () => undefined
};

/** What assembling one committee change leaves: how far the signing is, and the transaction once it is complete. */
export interface CommitteeChangeAssembled {
  readonly have: number;
  readonly required: number;
  /** The places on the committee holding the contract now whose signatures verify, in increasing order. */
  readonly indexesSigned: number[];
  /** The signatures that count, one per place, in increasing order of place: the only ones worth keeping. */
  readonly counted: readonly PlaceSignature[];
  /** The proven transaction, once enough of the committee holding the contract now has signed. */
  readonly proven: Uint8Array | null;
}

/**
 * A contract's committee change from the signatures its committee's wallets made, proven once they reach the threshold on the
 * chain (`buildCommitteeChange`). This service holds no committee key and signs nothing.
 */
export function committeeChangeWith(
  network: string,
  now: () => number = Date.now
): (input: {
  read: AuthorityRead;
  to: Committee;
  signatures: readonly PlaceSignature[];
  label: string;
}) => Promise<CommitteeChangeAssembled> {
  return async ({ read, to, signatures, label }) => {
    const L = await import('@midnightntwrk/ledger-v9');
    const built = buildCommitteeChange(L, {
      read,
      to,
      signatures,
      network,
      label,
      ttl: new Date(now() + 30 * 60_000)
    });
    if (built.unproven === null) {
      return {
        have: built.have,
        required: built.required,
        indexesSigned: built.indexesSigned,
        counted: built.counted,
        proven: null
      };
    }
    if (!(built.unproven instanceof L.Transaction))
      throw new Error('the committee change was not built as a transaction');
    const proven = await built.unproven.prove(neverAsked, L.CostModel.initialCostModel());
    return {
      have: built.have,
      required: built.required,
      indexesSigned: built.indexesSigned,
      counted: built.counted,
      proven: proven.serialize()
    };
  };
}
