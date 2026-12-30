/** The vault contract's circuits, and the account circuits devices prove beside them. */
import type { Contract } from '@midnightntwrk/compact-js/effect/Contract';
import type { Contract as Account } from 'vaults-contracts/account';
import type { Contract as Vault } from 'vaults-contracts/vault';

import { ACCOUNT_CIRCUITS_A_DEVICE_PROVES, accountCircuitsProvedBy } from './deferral.js';

/** A vault circuit and an account circuit, each by the name its compiled contract gives it. */
export type VaultCircuit = Contract.ProvableCircuitId<Vault<object>>;
type AccountCircuit = Contract.ProvableCircuitId<Account<object>>;

interface VaultCircuitRow {
  /** The account's circuits it calls in the same transaction, each a proof of its own made with the account's key. */
  readonly calls: readonly AccountCircuit[];
  /** Whether a signer's wallet proves it; no other device proves a vault's circuit. */
  readonly theWalletProves: boolean;
  /** Whether it pays people: it and what it calls may be proved by a server the company chose, and no other circuit may. */
  readonly pays: boolean;
  /** Whether it takes a value, as an argument or from a witness, that its proof keeps off the chain: whoever proves it sees that value. */
  readonly carriesASecret: boolean;
}

/** Every circuit the compiled vault proves, once: what it calls in the account, whether a wallet proves it and whether it pays. */
export const VAULT_CIRCUIT_TABLE: Readonly<Record<VaultCircuit, VaultCircuitRow>> = Object.freeze({
  batchPayout: { calls: ['recordBatchFromVault'], theWalletProves: false, pays: true, carriesASecret: true },
  deposit: { calls: ['removalCount'], theWalletProves: true, pays: false, carriesASecret: true },
  depositUnshielded: { calls: [], theWalletProves: true, pays: false, carriesASecret: false },
  mergeNotes: { calls: [], theWalletProves: true, pays: false, carriesASecret: true },
  payout: { calls: ['recordPaymentFromVault'], theWalletProves: true, pays: true, carriesASecret: true },
  payoutUnshielded: { calls: ['recordPaymentFromVault'], theWalletProves: true, pays: true, carriesASecret: true },
  retire: { calls: ['vaultGovernance'], theWalletProves: true, pays: false, carriesASecret: true },
  setConverter: { calls: ['vaultGovernance'], theWalletProves: false, pays: false, carriesASecret: true },
  setNonceSecret: { calls: ['approveVaultChange'], theWalletProves: true, pays: false, carriesASecret: true },
  splitNote: { calls: ['approveVaultChange'], theWalletProves: false, pays: false, carriesASecret: true },
  writeSecretCopy: { calls: [], theWalletProves: true, pays: false, carriesASecret: true }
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

/** The vault circuits a signer's wallet proves on its own device, sorted. */
export const VAULT_CIRCUITS_A_WALLET_PROVES: readonly VaultCircuit[] = Object.freeze(
  VAULT_CIRCUITS.filter((c) => VAULT_CIRCUIT_TABLE[c].theWalletProves)
);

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
