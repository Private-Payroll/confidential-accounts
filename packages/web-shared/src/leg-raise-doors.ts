/** What raising a payroll leg on this device is handed, and the refusal it answers with. */
import type { CompanyLabel } from 'midnight-identity/profile/company-label';

import type { Hex } from '../../../src/core/crypto.js';
import type { SealedProposal } from '../../../src/core/types.js';
import type { buildRetryRun, buildRun, DetailsOfKind, rootOfPayments } from '../../../src/midnight/payout-tree.js';
import type { RaiseDoors } from './payroll-run-on-device.js';
import type { RecordsEntered } from './record-entered-here.js';
import type { CompanyRecordsHere } from './run-rebuilt-here.js';

/** Why this device did not raise a leg. Nothing was written down, built or sent. */
export class LegNotRaisedHere extends Error {
  constructor(why: string) {
    super(`${why.replace(/\.?\s*$/u, '.')} Nothing was written down or sent, and no fee was spent.`);
    this.name = 'LegNotRaisedHere';
  }
}

/** The account's own functions a run's identity on the chain is made with: a leg's, a retry's or a one-off's. */
export interface RunIdentityFunctions {
  readonly runPayload: (
    root: Uint8Array,
    payees: bigint,
    opensAt: bigint,
    closesAt: bigint,
    required: bigint
  ) => Uint8Array;
  readonly proposalIdOf: (payload: Uint8Array, vault: Uint8Array, salt: Uint8Array) => Uint8Array;
  /** A run's salt: the leg it pays again (none for a leg of the run) and its fresh half (`vouchedFreshOf`). */
  readonly retrySaltOf: (legRoot: Uint8Array, fresh: Uint8Array) => Uint8Array;
  readonly noVault: () => Uint8Array;
}

/** The functions a run's identity is made with, and the leaf details a payee's leaf is made with. */
interface RunIdentityDeps extends RunIdentityFunctions {
  readonly detailsOf: DetailsOfKind;
  /** The payout tree a run is raised over, built with the contract's own circuits (`payout-tree.ts`): handed in by whoever
   * holds them, because the page itself loads no contract. */
  readonly buildRun: typeof buildRun;
  readonly buildRetryRun: typeof buildRetryRun;
  readonly rootOfPayments: typeof rootOfPayments;
}

export interface LegRaiseDoors extends RaiseDoors {
  readonly records: CompanyRecordsHere & { readonly proposals: () => Promise<readonly SealedProposal[]> };
  /**
   * This device's seat in the directory, the key epoch a bare key seals at, and a random value and proposal name; the
   * random value and the head checked last make the fresh half of the salt, `retrySaltOf(leg, fresh)` (`vouchedFreshOf`).
   */
  readonly filing: {
    readonly seat: string;
    readonly keyEpoch: number;
    readonly salt: () => string;
    readonly newId: () => string;
  };
  /** The company's account and label, which each payslip's receipt names. */
  readonly company: { readonly account: string | null; readonly label: CompanyLabel | null };
  readonly runs: RunIdentityDeps;
  readonly now?: () => Date;
  /**
   * The one filing call, bound to this company and seat, and the anchor this
   * device moves on once a run is raised: at most one anchor per run raised.
   */
  readonly recorded: { readonly entered: RecordsEntered; readonly anchor: () => Promise<unknown> };
}

export const DIGITS = /^[0-9]+$/u;
export const hex = (b: Uint8Array): Hex => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('') as Hex;
