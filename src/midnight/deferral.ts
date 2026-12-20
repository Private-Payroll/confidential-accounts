/** Which circuits a company account carries, by name, and in which of its creation's steps each arrives. */

import type { ProvableCircuits } from '../../contracts/managed/contract/index.js';
import type { AccountPrivateState } from '../../contracts/src/witnesses.js';
import { BYTES_WRITTEN_LIMIT, extrinsicCeiling } from '../../scripts/dispatch-ceiling.js';

/** A circuit of the compiled account that is proved, and so deployed with a verifier key. */
export type DeployedCircuit = keyof ProvableCircuits<AccountPrivateState>;

/**
 * Who proves an account circuit on a device: a signer governing, anchoring or charging a run, an invited person taking a
 * seat, or anyone at all; a circuit no device proves on its own is proved as a vault's call or not on a device.
 */
export type AccountProver = 'governs' | 'anchors' | 'charges' | 'invitee' | 'anyone';

interface AccountCircuitRow {
  /** The creation step that inserts it, counted from 1 for the deploy, or the plug-ins the super admins insert later. */
  readonly arrives: 1 | 2 | 3 | 'plug-in';
  readonly provedBy: AccountProver | null;
  /** Whether it takes a value, as an argument or from a witness, that its proof keeps off the chain: only a device proves it. */
  readonly carriesASecret: boolean;
}

/** Every circuit the compiled account proves, once: what brings it onto the chain and which device proves it. */
export const ACCOUNT_CIRCUIT_TABLE: Readonly<Record<DeployedCircuit, AccountCircuitRow>> = Object.freeze({
  adopt: { arrives: 1, provedBy: 'governs', carriesASecret: true },
  anchor: { arrives: 2, provedBy: 'anchors', carriesASecret: true },
  approve: { arrives: 1, provedBy: 'governs', carriesASecret: true },
  approveVaultChange: { arrives: 2, provedBy: null, carriesASecret: true },
  cancel: { arrives: 1, provedBy: 'governs', carriesASecret: true },
  clearRun: { arrives: 2, provedBy: 'charges', carriesASecret: true },
  closeDeadProposal: { arrives: 1, provedBy: 'anyone', carriesASecret: false },
  grantHelper: { arrives: 'plug-in', provedBy: null, carriesASecret: true },
  holdRun: { arrives: 2, provedBy: null, carriesASecret: true },
  liftBrake: { arrives: 3, provedBy: null, carriesASecret: true },
  propose: { arrives: 1, provedBy: 'governs', carriesASecret: true },
  proposeCompanyChange: { arrives: 1, provedBy: null, carriesASecret: true },
  pullBrake: { arrives: 3, provedBy: null, carriesASecret: true },
  raiseRunByGrant: { arrives: 'plug-in', provedBy: null, carriesASecret: true },
  recordBatchFromVault: { arrives: 2, provedBy: null, carriesASecret: true },
  recordPaymentFromVault: { arrives: 2, provedBy: null, carriesASecret: true },
  recoverAnchor: { arrives: 2, provedBy: 'anchors', carriesASecret: true },
  releaseHold: { arrives: 2, provedBy: null, carriesASecret: true },
  removalCount: { arrives: 1, provedBy: null, carriesASecret: false },
  removeSignerAndSetThreshold: { arrives: 1, provedBy: 'governs', carriesASecret: true },
  reseatSigner: { arrives: 2, provedBy: null, carriesASecret: true },
  revokeGrant: { arrives: 'plug-in', provedBy: null, carriesASecret: true },
  rotateCompanyKeys: { arrives: 3, provedBy: 'governs', carriesASecret: true },
  sealToSeat: { arrives: 2, provedBy: 'governs', carriesASecret: true },
  seatInvited: { arrives: 1, provedBy: 'invitee', carriesASecret: true },
  setBrake: { arrives: 3, provedBy: null, carriesASecret: true },
  setPolicy: { arrives: 2, provedBy: 'governs', carriesASecret: true },
  setPolicyBar: { arrives: 2, provedBy: 'governs', carriesASecret: true },
  setThreshold: { arrives: 1, provedBy: 'governs', carriesASecret: true },
  setVaultThreshold: { arrives: 2, provedBy: 'governs', carriesASecret: true },
  vaultGovernance: { arrives: 2, provedBy: null, carriesASecret: true }
});

const isAccountCircuit = (name: string): name is DeployedCircuit => Object.hasOwn(ACCOUNT_CIRCUIT_TABLE, name);
const ACCOUNT_CIRCUIT_NAMES: readonly DeployedCircuit[] = Object.keys(ACCOUNT_CIRCUIT_TABLE)
  .filter(isAccountCircuit)
  .sort();
const accountCircuitsWhere = (keep: (row: AccountCircuitRow) => boolean): readonly DeployedCircuit[] =>
  Object.freeze(ACCOUNT_CIRCUIT_NAMES.filter((name) => keep(ACCOUNT_CIRCUIT_TABLE[name])));

/** The account circuits `prover` proves on its own device, sorted. */
export const accountCircuitsProvedBy = (prover: AccountProver): readonly string[] =>
  accountCircuitsWhere((row) => row.provedBy === prover);

/** Every account circuit some device proves on its own, sorted: what a signer's or invited person's wallet proves. */
export const ACCOUNT_CIRCUITS_A_DEVICE_PROVES: readonly string[] = accountCircuitsWhere((row) => row.provedBy !== null);

/**
 * The circuits the deploy itself carries: what a company needs to exist and govern itself and nothing that pays,
 * so a company whose later steps never land fails closed.
 */
export const FIRST_STEP_CIRCUITS: readonly DeployedCircuit[] = accountCircuitsWhere((row) => row.arrives === 1);

/** The circuits the first maintenance update inserts straight after the deploy, signed by the authority it installed. */
export const SECOND_STEP_CIRCUITS: readonly DeployedCircuit[] = accountCircuitsWhere((row) => row.arrives === 2);

/** The circuits the second maintenance update inserts once the first has landed: the brake and the key rotation. */
export const THIRD_STEP_CIRCUITS: readonly DeployedCircuit[] = accountCircuitsWhere((row) => row.arrives === 3);

/** The steps of a company's creation in order: the deploy's circuits, then each maintenance update's. */
export const CREATION_STEPS = [FIRST_STEP_CIRCUITS, SECOND_STEP_CIRCUITS, THIRD_STEP_CIRCUITS] as const;

/** Every circuit a maintenance update of the creation inserts, in step order: what the deploy does not carry. */
export const LATER_STEP_CIRCUITS: readonly DeployedCircuit[] = Object.freeze(CREATION_STEPS.slice(1).flat());

/** Every circuit a finished company account carries: its creation steps together, sorted. */
export const DEPLOYED_CIRCUITS: readonly string[] = Object.freeze(CREATION_STEPS.flat().sort());

/** The grant circuits, never in a company's creation: its super admins insert all three together, once and for good. */
export const PLUGIN_CIRCUITS: readonly DeployedCircuit[] = accountCircuitsWhere((row) => row.arrives === 'plug-in');

/**
 * The circuits an account should carry, given what it carries: `creation`, with every plug-in once any is on, so a
 * company holding some plug-ins and not all is refused by name.
 */
export const accountCircuitsFor = (
  carries: (name: string) => boolean,
  creation: readonly string[] = DEPLOYED_CIRCUITS
): readonly string[] => (PLUGIN_CIRCUITS.some(carries) ? [...creation, ...PLUGIN_CIRCUITS] : creation);

/** The most bytes one transaction may write, from the node's own weights; every creation step is measured against it. */
export const PER_TRANSACTION_CEILING = extrinsicCeiling(BYTES_WRITTEN_LIMIT);

/** Why a transaction writing `bytesWritten` would be refused for its size, or null when it fits. */
export function overTheCeiling(bytesWritten: bigint | number, what: string): string | null {
  const written = Number(bytesWritten);
  if (!Number.isFinite(written) || written < 0)
    return `${what} could not be measured, so it is not sent. Nothing was sent.`;
  return written <= PER_TRANSACTION_CEILING
    ? null
    : `${what} writes ${written.toLocaleString('en')} bytes, more than the ${PER_TRANSACTION_CEILING.toLocaleString('en')} one ` +
        'transaction may write, so the chain would refuse it. Nothing was sent.';
}

const STEPS: readonly (readonly string[])[] = CREATION_STEPS;

/** Which step of a company's creation adds a circuit, counted from 1 for the deploy, or null for a name the account does not have. */
export const creationStepOf = (name: string): number | null => {
  const at = STEPS.findIndex((step) => step.includes(name));
  return at === -1 ? null : at + 1;
};

/** The first maintenance update of the creation whose circuits the account does not all carry, as its index in
 * `CREATION_STEPS`, or null once every later step has landed. */
export const owedCreationStep = (carries: (name: string) => boolean): number | null => {
  const at = STEPS.findIndex((step, i) => i > 0 && !step.every(carries));
  return at === -1 ? null : at;
};

const DEPLOYED = new Set<string>(DEPLOYED_CIRCUITS);

export const isDeployedCircuit = (name: string): boolean => DEPLOYED.has(name);
