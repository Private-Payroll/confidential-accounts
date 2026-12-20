import REGISTRY_INFO from '../../../../contracts/managed-registry/compiler/contract-info.json' with { type: 'json' };
import { ACCOUNT_CIRCUITS_A_DEVICE_PROVES } from '../../../../src/midnight/deferral.js';
import {
  ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS,
  VAULT_CIRCUITS,
  vaultCircuitsProvedBy
} from '../../../../src/midnight/vault-contract.js';

/**
 * The account circuits this wallet proves itself, every one a device proves on its own as the account's table names
 * them, kept apart from the builders so the key-copying script reads them without one.
 */
export const ACCOUNT_CIRCUITS_THE_WALLET_PROVES: readonly string[] = ACCOUNT_CIRCUITS_A_DEVICE_PROVES;

/** The vault circuits this wallet proves itself, as the vault's table names them; it holds no key for any other. */
export const VAULT_CIRCUITS_THE_WALLET_PROVES: readonly string[] = vaultCircuitsProvedBy('wallet');

const EVERY_CALL: Readonly<Record<string, readonly string[] | undefined>> = ACCOUNT_CIRCUITS_EVERY_VAULT_CIRCUIT_CALLS;

/**
 * The account circuits each vault circuit this wallet proves calls in the same transaction, read off the vault's one
 * list (vault-contract.ts); a call missing here is a proof the wallet cannot make, so the transaction stops at it.
 */
export const ACCOUNT_CIRCUITS_EACH_VAULT_CIRCUIT_CALLS: Readonly<Record<string, readonly string[]>> = Object.freeze(
  Object.fromEntries(
    VAULT_CIRCUITS_THE_WALLET_PROVES.map((c) => {
      const calls: readonly string[] | undefined = EVERY_CALL[c];
      if (calls === undefined)
        throw new Error(`${c} is not one of the vault's circuits, so which account circuits it calls is not known.`);
      return [c, calls];
    })
  )
);

/** The account circuits a vault circuit this wallet proves calls: the wallet proves each, only as that call. */
export const ACCOUNT_CIRCUITS_THE_WALLETS_VAULT_CIRCUITS_CALL: readonly string[] = Object.freeze([
  ...new Set(VAULT_CIRCUITS_THE_WALLET_PROVES.flatMap((c) => ACCOUNT_CIRCUITS_EACH_VAULT_CIRCUIT_CALLS[c] ?? []))
]);

/** Every account circuit this wallet holds a proving key for, each once: what it copies into its own keys and pins. */
export const ACCOUNT_CIRCUITS_THE_WALLET_HOLDS_KEYS_FOR: readonly string[] = Object.freeze([
  ...ACCOUNT_CIRCUITS_THE_WALLET_PROVES,
  ...ACCOUNT_CIRCUITS_THE_WALLETS_VAULT_CIRCUITS_CALL
]);

/** Every vault circuit's verifier key, which a vault's deploy installs, as the vault's own list names them. */
export const VAULT_CIRCUITS_THE_WALLET_DEPLOYS: readonly string[] = Object.freeze([...VAULT_CIRCUITS]);

/** The private registry's proving circuits, read off its compile: its one write, the person's sealed entry for a company. */
export const REGISTRY_CIRCUITS_THE_WALLET_PROVES: readonly string[] = Object.freeze(
  REGISTRY_INFO.circuits.filter((c) => c.proof).map((c) => c.name)
);
