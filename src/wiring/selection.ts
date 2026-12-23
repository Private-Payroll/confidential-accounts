/** Which implementation of the ledger boundary runs: the chain's. Ledger, proof system and commitment scheme are chosen together, since a leaf made under another scheme cannot be proved. */
/* Imports no ledger: a page loads this module, and a ledger reaches node:fs and WebAssembly. */
import type { CommitmentScheme, Ledger, ProofSystem } from 'vaults-core/core/ledger.js';
import type { WiringName } from 'vaults-core/core/provenance.js';
import { MidnightCommitments } from 'vaults-core/midnight/commitments.js';

/** One implementation of the boundary: the stateless commitment scheme, and a factory for each half that holds state. */
export interface Wiring {
  /** Which set this is. A record is marked by the ledger that wrote it, never by this name. */
  readonly name: WiringName;
  readonly commitments: CommitmentScheme;
  createLedger(): Ledger;
  createProofSystem(): ProofSystem;
}

const SELECTED_NAME: WiringName = 'chain';

const NO_DEPLOYMENT =
  'a ledger was asked for from a build that has not resolved a deployment. This product ' +
  'runs against a chain, and reaching one needs four facts with no defaults: the address ' +
  'of the deployed contract, an indexer, a node, and a proof server. A build with no ' +
  'filesystem to read them from - the browser-only build is the one that does this - can ' +
  'render its screens and cannot reach an account, a balance or a round.';

const refuse = (): never => {
  throw new Error(NO_DEPLOYMENT);
};

/* The factories refuse: a ledger needs a deployment, which only `product.ts` resolves. */
const SELECTED: Wiring = {
  name: SELECTED_NAME,
  commitments: MidnightCommitments,
  createLedger: refuse,
  createProofSystem: refuse
};

/** The chosen set. There is no way to ask for another, or for one part of it. */
export function wiring(): Wiring {
  return SELECTED;
}
