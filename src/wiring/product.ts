/** The set the product runs, assembled where a deployment can be read, and the refusal printed when it cannot be. */
import type { Ledger, ProofSystem } from 'vaults-core/core/ledger.js';

import type { ContractBook } from './account-contract.js';
import { chainWiring } from './chain.js';
import { type Deployment, deployment } from './deployment.js';
import { type Wiring, wiring } from './selection.js';
import type { WriteCapability } from './write-capability.js';

/** What starting against a chain produced: a value, so an entry point never has to catch to know whether it may serve. */
export type Startup =
  | { readonly started: true; readonly wiring: Wiring; readonly deployment: Deployment }
  | { readonly started: false; readonly refusal: string; readonly wiring: Wiring };

/** The heading an operator reads first; one constant, so what a person sees and what a check looks for cannot drift. */
export const CANNOT_START = 'this deployment cannot start, and nothing has been served.';

/** The block printed when the deployment's facts are missing, made from whatever was thrown. */
export function startupRefusal(thrown: unknown): string {
  const cause = thrown instanceof Error ? thrown.message : typeof thrown === 'string' ? thrown : String(thrown);
  return (
    `${CANNOT_START}\n\n${cause}\n\n` +
    'This product runs against a chain and has no other mode to fall back to, so a ' +
    'deployment that cannot say which contract it is talking to is one that must not ' +
    'answer questions about accounts, balances or rounds.'
  );
}

/** Whether the scheme the page was handed and the one the ledger writes under are different objects. */
export function halvesDisagree(
  built: { readonly name: string; readonly commitments: unknown },
  selected: { readonly name: string; readonly commitments: unknown }
): string | null {
  /* Identity, not equivalence: two schemes that agree today may diverge tomorrow. */
  if (built.commitments !== selected.commitments) {
    return (
      'the ledger about to be built computes commitments under a different scheme from ' +
      'the one this build hands to a device for deriving its own seat. A leaf computed ' +
      'under one scheme is meaningless to the contract under the other, and nothing would ' +
      'say so until a proof was attempted on chain - by which point the leaves already ' +
      'written cannot be proved, and the money behind them cannot be spent by the signers ' +
      'it belongs to.'
    );
  }
  if (built.name !== selected.name) {
    return (
      `the ledger about to be built marks its records "${built.name}" and this build is ` +
      `selected as "${selected.name}". A record is read back by the word it carries, so two ` +
      'answers here means records nothing can classify afterwards.'
    );
  }
  return null;
}

/** Assembles the running set from a deployment already resolved. */
export function assembleFor(d: Deployment, book: ContractBook, capability?: WriteCapability): Wiring {
  const selected = wiring();
  const chain = chainWiring(d, book, capability);

  const disagreement = halvesDisagree({ name: chain.name, commitments: chain.commitments }, selected);
  if (disagreement !== null) throw new Error(disagreement);

  return {
    name: selected.name,
    commitments: selected.commitments,
    createLedger: () => chain.createLedger(),
    createProofSystem: () => chain.createProofSystem()
  };
}

/** A ledger for a process with no deployment: every question it is asked is refused with the reason. */
export function unconfiguredLedger(refusal: string, _name: Wiring['name']): Ledger {
  const no = (what: string): Promise<never> => Promise.reject(new Error(`${what} cannot be answered: ${refusal}`));

  return {
    /* It has written no record, so it refuses to name what wrote one. */
    get wiring(): never {
      throw new Error('which ledger wrote this record cannot be answered: nothing has been written. ' + refusal);
    },
    describe: () => 'no ledger: this deployment has not been told which contract to talk to',

    open: () => no('opening an account'),
    address: () => no('the address of an account'),
    status: () => no('the state of an account'),
    paidAmong: () => no('what has been paid among a set of signers'),
    paidOnceAmong: () => no('who has been paid for which month'),
    fetch: () => no('a stored record'),
    propose: () => no('raising a round'),
    proposeRun: () => no('raising a payroll round'),
    approve: () => no('approving a round'),
    cancel: () => no('cancelling a round'),
    removeSigner: () => no('removing a signer'),
    setThreshold: () => no('changing the approval threshold'),
    setVaultThreshold: () => no("changing a vault's approval threshold")
  } as Ledger;
}

/** The same, for the proof system. Nothing is proved without a proof server. */
export function unconfiguredProofSystem(refusal: string): ProofSystem {
  const no = (what: string): Promise<never> => Promise.reject(new Error(`${what} cannot be done: ${refusal}`));
  return {
    prove: () => no('proving a circuit'),
    verify: () => no('verifying a proof'),
    describe: () => 'no proof system: this deployment has not been told where its proof server is'
  };
}

/** The whole set for a process that could not resolve a deployment; the commitment scheme is still the real one. */
export function unconfiguredWiring(refusal: string): Wiring {
  const selected = wiring();
  return {
    name: selected.name,
    commitments: selected.commitments,
    createLedger: () => unconfiguredLedger(refusal, selected.name),
    createProofSystem: () => unconfiguredProofSystem(refusal)
  };
}

/** Reads the deployment, assembles the set, and reports either. */
export function startProduct(
  book: ContractBook,
  root: string = process.cwd(),
  settings?: Parameters<typeof deployment>[1],
  capability?: WriteCapability
): Startup {
  try {
    const d = deployment(root, settings);
    return { started: true, wiring: assembleFor(d, book, capability), deployment: d };
  } catch (e) {
    const refusal = startupRefusal(e);
    /* A set is still returned so the caller decides whether to carry on; every question it is asked is refused. */
    return { started: false, refusal, wiring: unconfiguredWiring(refusal) };
  }
}
