/** A proof provider that hands a remote prover only calls into the company's contracts that carry no secret. */
import type { ProofProvider, PublicDataProvider } from '@midnightntwrk/midnight-js-types';

import { RefusedBecause } from '../core/refused-because.js';
import { nameOf } from './account-deploy.js';
import { contractStateAt } from './contract-state-at.js';
import { ACCOUNT_CIRCUIT_TABLE } from './deferral.js';
import { VAULT_CIRCUIT_TABLE } from './vault-contract.js';

/** The entry points deployed at a contract's address, or null when nothing is deployed there. */
export type EntryPointsAt = (address: string) => Promise<readonly string[] | null>;

/** The entry points the chain holds at an address, as `publicData` serves its state. */
export const entryPointsAtFrom =
  (publicData: Pick<PublicDataProvider, 'queryContractState'>): EntryPointsAt =>
  async (address) =>
    (await contractStateAt(publicData, address))?.operations().map(nameOf) ?? null;

const TABLES: readonly Readonly<Record<string, { readonly carriesASecret: boolean }>>[] = [
  ACCOUNT_CIRCUIT_TABLE,
  VAULT_CIRCUIT_TABLE
];

/* A contract is the account or a vault when each of its entry points is one of that contract's circuits. */
const tableOf = (entryPoints: readonly string[] | null) => {
  const fits = TABLES.filter(
    (table) => entryPoints !== null && entryPoints.length > 0 && entryPoints.every((e) => Object.hasOwn(table, e))
  );
  return fits.length === 1 ? fits[0] : undefined;
};

/** A transaction refused before any prover saw it: it calls a circuit only a device holding its secrets may prove. */
export class SecretProvedOnlyOnTheDevice extends RefusedBecause {
  constructor(readonly circuits: readonly string[]) {
    super(
      `${circuits.join(', ')} may carry a secret of the company or one of its people, so it is proved only on their own ` +
        'device and was not sent to the prover.',
      'Nothing was proved or sent.'
    );
    this.name = 'SecretProvedOnlyOnTheDevice';
  }
}

/**
 * `remote`, asked only for calls whose contract, read at its address, is the account or a vault whose row for the
 * circuit keeps nothing; a contract that cannot be read is refused as one that may.
 * @throws SecretProvedOnlyOnTheDevice from `proveTx`, naming each such circuit the transaction calls.
 */
export const remoteProverOfNoSecret = (remote: ProofProvider, entryPointsAt: EntryPointsAt): ProofProvider => ({
  supportedEras: remote.supportedEras,
  async proveTx(unprovenTx, proveTxConfig) {
    const { Transaction } = await import('@midnightntwrk/ledger-v9');
    const tx = unprovenTx.deserialize({ v9: Transaction });
    const calls = [...(tx.intents?.values() ?? [])].flatMap((intent) =>
      intent.actions.flatMap((action) =>
        'entryPoint' in action ? [{ address: String(action.address), circuit: nameOf(action.entryPoint) }] : []
      )
    );
    const read = new Map<string, Promise<readonly string[] | null>>();
    const readOnce = (address: string) => {
      const at =
        read.get(address) ??
        entryPointsAt(address).catch(() => {
          /* unread: refused below as one that may carry a secret */
          return null;
        });
      read.set(address, at);
      return at;
    };
    const carried: string[] = [];
    for (const { address, circuit } of calls) {
      if (tableOf(await readOnce(address))?.[circuit]?.carriesASecret !== false) carried.push(circuit);
    }
    if (carried.length > 0) throw new SecretProvedOnlyOnTheDevice([...new Set(carried)].sort());
    return remote.proveTx(unprovenTx, proveTxConfig);
  }
});
