/** The vault contract's circuits, the account circuits devices prove beside them, and the find that serves a vault. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import type { CompiledContract } from '@midnightntwrk/compact-js/effect/CompiledContract';
import type { Contract } from '@midnightntwrk/compact-js/effect/Contract';
import type {
  Ledger9CircuitCallTxInterface,
  Ledger9Contract,
  Ledger9ContractProviders,
  Ledger9FinalizedCallTxData
} from '@midnightntwrk/midnight-js-contracts';
import { asContractAddress } from '@midnightntwrk/midnight-js-types';

import type { Contract as Account } from '../../contracts/managed/contract/index.js';
import type { Contract as Vault } from '../../contracts/managed-vault/contract/index.js';
import { servedContractStateAt } from './contract-state-at.js';
import { ACCOUNT_CIRCUITS_A_DEVICE_PROVES, accountCircuitsProvedBy } from './deferral.js';
import { assertVaultLedgerIsThisBuilds } from './vault-ledger-shape.js';

/** A vault circuit and an account circuit, each by the name its compiled contract gives it. */
export type VaultCircuit = Contract.ProvableCircuitId<Vault<object>>;
type AccountCircuit = Contract.ProvableCircuitId<Account<object>>;

/** What a finalised vault call returns: the transaction it landed in and the Zswap state the circuit left. */
export type VaultCallResult = Ledger9FinalizedCallTxData<Vault<unknown>, VaultCircuit>;

/** Who proves a vault circuit on a device: the signers' wallet, or a depositor's page. */
export type VaultProver = 'wallet' | 'depositor';

interface VaultCircuitRow {
  /** The account's circuits it calls in the same transaction, each a proof of its own made with the account's key. */
  readonly calls: readonly AccountCircuit[];
  readonly provedBy: readonly VaultProver[];
  /** Whether it takes a value, as an argument or from a witness, that its proof keeps off the chain: only a device proves it. */
  readonly carriesASecret: boolean;
}

/** Every circuit the compiled vault proves, once: what it calls in the account and which devices prove it. */
export const VAULT_CIRCUIT_TABLE: Readonly<Record<VaultCircuit, VaultCircuitRow>> = Object.freeze({
  batchPayout: { calls: ['recordBatchFromVault'], provedBy: [], carriesASecret: true },
  deposit: { calls: ['removalCount'], provedBy: ['wallet', 'depositor'], carriesASecret: true },
  depositUnshielded: { calls: [], provedBy: ['depositor'], carriesASecret: false },
  mergeNotes: { calls: [], provedBy: ['wallet'], carriesASecret: true },
  payout: { calls: ['recordPaymentFromVault'], provedBy: ['wallet'], carriesASecret: true },
  payoutUnshielded: { calls: ['recordPaymentFromVault'], provedBy: ['wallet'], carriesASecret: true },
  retire: { calls: ['vaultGovernance'], provedBy: ['wallet'], carriesASecret: true },
  setConverter: { calls: ['vaultGovernance'], provedBy: [], carriesASecret: true },
  setNonceSecret: { calls: ['approveVaultChange'], provedBy: ['wallet'], carriesASecret: true },
  splitNote: { calls: ['approveVaultChange'], provedBy: [], carriesASecret: true },
  writeSecretCopy: { calls: [], provedBy: ['wallet'], carriesASecret: true }
});

const isVaultCircuit = (name: string): name is VaultCircuit => Object.hasOwn(VAULT_CIRCUIT_TABLE, name);

/**
 * The circuits the compiled vault has, all of them deployed, sorted so a diff of the list is a diff of the
 * deployment; the vault has no deferred split, so this is never the account's `deferral.ts`.
 */
export const VAULT_CIRCUITS: readonly VaultCircuit[] = Object.freeze(
  Object.keys(VAULT_CIRCUIT_TABLE).filter(isVaultCircuit).sort()
);

/** The account's circuits each vault circuit calls in the same transaction, read off the vault's table. */
export const ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS: Readonly<
  Partial<Record<VaultCircuit, readonly AccountCircuit[]>>
> = Object.freeze(Object.fromEntries(VAULT_CIRCUITS.map((c) => [c, VAULT_CIRCUIT_TABLE[c].calls])));

/** The vault circuits `prover` proves on its own device, sorted. */
export const vaultCircuitsProvedBy = (prover: VaultProver): readonly VaultCircuit[] =>
  Object.freeze(VAULT_CIRCUITS.filter((c) => VAULT_CIRCUIT_TABLE[c].provedBy.includes(prover)));

/**
 * Every callee above once, sorted: the only account circuits a device proves beside a vault's. No vault circuit
 * shares a name with one, which lets a prover pick the account's material by the circuit's name alone.
 */
export const ACCOUNT_CIRCUITS_A_VAULT_CALLS: readonly string[] = Object.freeze(
  [...new Set(Object.values(ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS).flat())].sort()
);

/** The account circuits a signer's own device builds and proves to govern the company, as the account's table names them. */
export const ACCOUNT_CIRCUITS_A_DEVICE_GOVERNS: readonly string[] = accountCircuitsProvedBy('governs');

/** Every one of the account's circuits whose proving material is served to a device, for any reason above. */
export const ACCOUNT_CIRCUITS_SERVED_TO_A_DEVICE: readonly string[] = Object.freeze([
  ...ACCOUNT_CIRCUITS_A_VAULT_CALLS,
  ...ACCOUNT_CIRCUITS_A_DEVICE_PROVES
]);

/* Entry points the account has always had and a vault never has, named here so the refusal does not move with the
   account's deployment lists. */
const ACCOUNT_TELLS = ['adopt', 'recordPaymentFromVault', 'setVaultThreshold'];

/** Entry-point names as strings, whatever the runtime hands back. */
const opNames = (state: { operations(): (string | Uint8Array)[] }): string[] =>
  state.operations().map((n) => (typeof n === 'string' ? n : new TextDecoder().decode(n)));

/**
 * Refuses an operations map that is not exactly the vault's own circuits, in both directions, saying so by name
 * when it is an account's.
 * @param where what is being described, since the remedy differs by where the refusal fires.
 */
export function assertVaultCircuitSet(names: string[], where: string): void {
  const expected = [...VAULT_CIRCUITS].sort();
  const actual = [...names].sort();
  if (expected.length === actual.length && expected.every((n, i) => n === actual[i])) return;

  const tells = actual.filter((n) => ACCOUNT_TELLS.includes(n));
  const isAccount = tells.length > 0;
  throw new Error(
    `${where} does not carry the ${expected.length} circuits a vault has.\n` +
      `  found:    ${actual.length ? actual.join(', ') : '(none)'}\n` +
      `  expected: ${expected.join(', ')}\n` +
      (isAccount
        ? 'THIS IS AN ACCOUNT, NOT A VAULT: it carries ' +
          tells.join(', ') +
          '. The account ' +
          'has its own client and its own find — findDeployedPartialContract in ' +
          'src/midnight/partial-contract.ts — because the account is a PARTIAL deployment and ' +
          'this one is not. Pointing a vault client at an account is a wrong address, and no ' +
          'retry changes the answer.\n'
        : 'A vault deploys whole — nothing is deferred — so a vault missing a circuit was not ' +
          'deployed by this client, and a vault carrying an extra one has been maintained ' +
          'since. Neither is a state to build calls on.\n') +
      "The list is the compiled vault contract's own (contracts/src/Vault.compact), so a " +
      'vault of this build always carries it.'
  );
}

/**
 * Refuses to work on a vault's private state under an empty address: the store files every entry under its
 * contract's address, so an empty one would be a prefix a second caller with no address shares.
 */
export function addressVaultPrivateState(vaultAddress: string): void {
  if (typeof vaultAddress !== 'string' || vaultAddress.trim().length === 0) {
    throw new Error(
      "refusing to address a vault's private state by an empty address. The store files " +
        'everything under `${contractAddress}:${privateStateId}`, so an empty address is not ' +
        'an absent prefix: it is a shared one, and a second caller with no address would ' +
        "read and write this vault's entries."
    );
  }
}

/**
 * Finds the vault at an address: its operations exactly the vault's own, its verifier keys compared with the
 * compiled ones through the SDK's own `verifyContractState`, and its ledger this build's; it stores and samples nothing.
 * @throws Error when no state is served, the circuits or keys differ, or the ledger is not this build's.
 */
export async function findDeployedVaultContract<C extends Ledger9Contract>(
  providers: Ledger9ContractProviders<C>,
  options: {
    readonly compiledContract: CompiledContract<C, Contract.PrivateState<C>>;
    readonly contractAddress: string;
  }
): Promise<{ callTx: Ledger9CircuitCallTxInterface<C>; circuits: string[] }> {
  const { contractAddress } = options;
  addressVaultPrivateState(contractAddress);

  const { verifyContractState, createCircuitCallTxInterface } = await import('@midnightntwrk/midnight-js-contracts');

  const served = await servedContractStateAt(providers.publicDataProvider, contractAddress);
  const state = served === null ? null : served.deserialize({ v9: ContractState });
  if (!served || !state) {
    /* Not "an empty vault": a state the node has finalised can read as absent to the indexer a moment later. */
    throw new Error(
      'no contract state came back for this vault. That is not an empty vault — an empty ' +
        'vault is a true statement and a missing state is our ignorance. Either nothing is ' +
        'deployed at this address, or the indexer has not caught up with a deploy that just ' +
        'landed. The address is deliberately not printed: a shielded output addressed to a ' +
        'vault without a deposit call is money nobody can spend.'
    );
  }

  assertVaultCircuitSet(opNames(state), 'the contract at the address given');

  const verifierKeys = await providers.zkConfigProvider.getVerifierKeys([...VAULT_CIRCUITS]);
  await verifyContractState(verifierKeys, served, asContractAddress(contractAddress));

  /* Neither check above opens the ledger, and a field no circuit reads yet is invisible to both: every deposit and
     payout resolves the vault here, so a vault this build cannot read is refused once, before any fee. */
  await assertVaultLedgerIsThisBuilds(state);

  /* No private-state id, so no call this interface builds reads or writes the private-state store. */
  return {
    callTx: createCircuitCallTxInterface(
      providers,
      options.compiledContract,
      asContractAddress(contractAddress),
      undefined
    ),
    circuits: opNames(state).sort()
  };
}
