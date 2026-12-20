/** The account's deploy-time maintenance authority, and the find that serves an account created in two steps. */
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import type { CompiledContract } from '@midnightntwrk/compact-js/effect/CompiledContract';
import type { Contract } from '@midnightntwrk/compact-js/effect/Contract';
import type {
  Ledger9CircuitCallTxInterface,
  Ledger9Contract,
  Ledger9ContractProviders
} from '@midnightntwrk/midnight-js-contracts';
import { asContractAddress, type FinalizedTxRead } from '@midnightntwrk/midnight-js-types';

import { servedContractStateAt } from './contract-state-at.js';
import { accountCircuitsFor, FIRST_STEP_CIRCUITS, LATER_STEP_CIRCUITS } from './deferral.js';
import type { PrivateStateAnswer } from './governed-call.js';
import { aCallInterfaceThatRefuses, CIRCUITS_THAT_READ_NO_WITNESS } from './governed-call.js';

/** A signing or verifying key as the runtime structures it: the tag names the signature scheme. */
export interface TaggedKey {
  tag: string;
  value: string;
}

/**
 * The maintenance authority a deploy is given; there is no default, because the SDK samples an unrecorded key.
 * 'unmaintainable' is the ledger's empty committee at threshold 1, which can never sign an update.
 */
export type MaintenanceAuthorityChoice =
  | { kind: 'committee'; committee: TaggedKey[]; threshold: number }
  | { kind: 'single-key'; signingKey: TaggedKey; temporary: { fixedBy: string } }
  | { kind: 'unmaintainable' };

/** What a deploy report may say about the authority: its shape, never its keys. */
export interface MaintenanceAuthorityDescription {
  kind: MaintenanceAuthorityChoice['kind'];
  committeeSize: number;
  threshold: number;
  /** Present only for 'single-key': what replaces it. */
  fixedBy?: string;
}

const AUTHORITY_OPTIONS_TEXT =
  'The deploy will not run without a maintenance authority, and it will not sample one:\n' +
  'a sampled key is one party able to change which proofs the contract accepts, alone,\n' +
  "outside the company's threshold — and if it is lost the contract can never be\n" +
  'maintained. Choose one of:\n' +
  '\n' +
  '  { kind: "committee", committee: [{tag,value}…], threshold: N }\n' +
  '      M-of-N verifying keys. Costs: the keys must be generated, held and\n' +
  "      recoverable by their owners before the deploy; the SDK's maintenance\n" +
  '      interface signs with one key, so an actual M-of-N update must also be\n' +
  '      assembled by hand when one is ever needed.\n' +
  '  { kind: "single-key", signingKey: {tag,value}, temporary: { fixedBy: "<what replaces it>" } }\n' +
  '      One key, deliberately, as a recorded temporary state. Costs: one lost\n' +
  '      or stolen key changes which proofs the contract accepts, knowingly, until\n' +
  '      what fixedBy names replaces this deployment.\n' +
  '  { kind: "unmaintainable" }\n' +
  '      No maintenance is ever possible on this deployment. Costs: a verifier-key\n' +
  '      bug is fixable only by the migration Option B already owes; there is no\n' +
  '      undo.\n' +
  '\n' +
  'The choice is a governance decision, recorded in the deploy report either way.';

/** The choice, validated, or a refusal that lays the options out; an absent choice is never defaulted. */
export function requireMaintenanceAuthority(
  choice: MaintenanceAuthorityChoice | undefined
): MaintenanceAuthorityChoice {
  if (!choice) {
    throw new Error('no maintenance authority was given.\n\n' + AUTHORITY_OPTIONS_TEXT);
  }
  if (choice.kind === 'committee') {
    if (!Array.isArray(choice.committee) || choice.committee.length === 0) {
      throw new Error(
        'a committee maintenance authority needs at least one verifying key. ' +
          'For "no maintenance, ever", say { kind: "unmaintainable" } — deliberately, not an empty list.'
      );
    }
    if (!Number.isInteger(choice.threshold) || choice.threshold < 1 || choice.threshold > choice.committee.length) {
      throw new Error(
        `a committee of ${choice.committee.length} cannot have threshold ${choice.threshold}: ` +
          'it must be an integer between 1 and the committee size. A threshold above the size ' +
          'is the unmaintainable state — say { kind: "unmaintainable" } if that is the intent.'
      );
    }
    // The signed data does not cover the signer index, so one holder's signature fills every seat
    // holding their key; `authorityValueRefusals` makes the same check when an update is built.
    const seats = choice.committee.map((k) => `${k.tag.toLowerCase()}:${k.value.toLowerCase()}`);
    if (new Set(seats).size !== seats.length)
      throw new Error(
        `this committee of ${seats.length} lists at least one key more than once, so it is not the ${choice.threshold}-of-${seats.length} it appears to be: one holder signs once and attaches that signature at every seat holding their key. Give each seat a distinct verifying key, or set the threshold to what the distinct holders can actually meet.`
      );
  }
  if (choice.kind === 'single-key' && !choice.temporary?.fixedBy?.trim()) {
    throw new Error(
      'a single-key maintenance authority is accepted only as a RECORDED temporary state: ' +
        'temporary.fixedBy must name what replaces it. A single unrecorded key is one omitted ' +
        'parameter away, and the record is the difference.'
    );
  }
  return choice;
}

export function describeMaintenanceAuthority(choice: MaintenanceAuthorityChoice): MaintenanceAuthorityDescription {
  switch (choice.kind) {
    case 'committee':
      return { kind: 'committee', committeeSize: choice.committee.length, threshold: choice.threshold };
    case 'single-key':
      return { kind: 'single-key', committeeSize: 1, threshold: 1, fixedBy: choice.temporary.fixedBy };
    case 'unmaintainable':
      return { kind: 'unmaintainable', committeeSize: 0, threshold: 1 };
  }
}

/** The refusal for a deploy the chain did not apply whole; it carries no key, since errors are logged. */
export const notDeployed = (record: FinalizedTxRead, contractAddress: string): Error =>
  new Error(
    `the chain did not apply this deploy whole (it answered ${record.status}), so the contract at '${contractAddress}' ` +
      'may hold none of the state this deploy gave it. Nothing was written to this device. Read the address on the ' +
      'chain before deploying again.'
  );

/** A key file's operation version, read by the one module the wallet, the page and this service share. */
export { operationVersionOfKeyFile } from 'midnight-identity/profile/contract-keys';

/** Finds the account at an address, refusing one whose creation's later steps have not all landed, and compares
 * its verifier keys, its plug-ins' once any is on, with the compiled ones through the SDK's own `verifyContractState`. */
export async function findDeployedPartialContract<C extends Ledger9Contract>(
  providers: Ledger9ContractProviders<C>,
  options: {
    compiledContract: CompiledContract<C, Contract.PrivateState<C>>;
    contractAddress: string;
    /** Where the private state is filed; `null` only for reads and the circuits open to anybody, checked per call. */
    privateStateId: PrivateStateAnswer;
  }
): Promise<{ callTx: Ledger9CircuitCallTxInterface<C> }> {
  const { verifyContractState, createCircuitCallTxInterface } = await import('@midnightntwrk/midnight-js-contracts');

  const { compiledContract, contractAddress } = options;
  const served = await servedContractStateAt(providers.publicDataProvider, contractAddress);
  const state = served === null ? null : served.deserialize({ v9: ContractState });
  if (!served || !state) {
    throw new Error(`no contract is deployed at '${contractAddress}'`);
  }

  // Refused by name here, before the key comparison would report it as a key mismatch.
  const unfinished = LATER_STEP_CIRCUITS.filter((name) => !state.operation(name));
  if (unfinished.length > 0 && FIRST_STEP_CIRCUITS.every((name) => state.operation(name))) {
    throw new Error(
      `the account at '${contractAddress}' was deployed and its creation was not finished: it does ` +
        `not carry ${unfinished.join(', ')}, which the later steps of a company's creation insert. ` +
        'Finish it with those steps, signed by the authority the deploy installed; ' +
        'until then the account can pay nothing.'
    );
  }

  const circuits = accountCircuitsFor((name) => state.operation(name) !== undefined);
  const verifierKeys = await providers.zkConfigProvider.getVerifierKeys([...circuits]);
  await verifyContractState(verifierKeys, served, asContractAddress(contractAddress));

  // A circuit that reads no witness is handed to the SDK with no id: the SDK refuses a `null` id on the call.
  return {
    callTx: aCallInterfaceThatRefuses(
      createCircuitCallTxInterface(
        providers,
        compiledContract,
        asContractAddress(contractAddress),
        options.privateStateId ?? undefined
      ),
      options.privateStateId,
      CIRCUITS_THAT_READ_NO_WITNESS,
      new Set(circuits)
    )
  };
}
