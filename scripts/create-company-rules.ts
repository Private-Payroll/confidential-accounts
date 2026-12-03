/** What the door that creates a company refuses, and what it takes as proof of one: plain values, no disk or wallet. */

/** What has to be arranged before anything can be created. */
export interface CreatePreconditions {
  /** A wallet holding NIGHT, generating DUST, whose seed this machine has. */
  readonly fundedSeed: boolean;
  /** A second wallet for the company itself. It holds nothing and pays nothing. */
  readonly companySeed: boolean;
  /** The recorded decision about who may change the contract's rules. */
  readonly maintenanceAuthority: boolean;
  /** The compiled contract with its proving and verifier keys. */
  readonly compiledContract: boolean;
  /** A proof server this machine can reach. */
  readonly proofServer: boolean;
}

const WHAT_IS_MISSING: Record<keyof CreatePreconditions, string> = {
  fundedSeed:
    'this machine holds no funded wallet, and creating a company costs a network fee. The ' +
    'wallet that pays needs NIGHT and needs to have been generating DUST long enough to ' +
    'have some',
  companySeed:
    'there is no wallet for the company itself. It holds no money and pays nothing - it ' +
    'signs the parts of the transaction the company owns, which is the half a fee payer ' +
    'is deliberately not allowed to touch',
  maintenanceAuthority:
    'no decision has been recorded about who may change which proofs this contract accepts. ' +
    'It is never sampled: a sampled key is one party able to change the rules alone, ' +
    "outside the company's own approval threshold, and if it is lost the contract can " +
    'never be maintained again',
  compiledContract:
    'the compiled contract and its proving keys are not on this machine, and creating a ' +
    'company is a proof against them',
  proofServer: 'no proof server is reachable, and every write to the chain is a proof'
};

/** The pieces in the order the work of arranging them happens, which is the order a refusal lists them in. */
export const PRECONDITIONS: (keyof CreatePreconditions)[] = [
  'maintenanceAuthority',
  'compiledContract',
  'proofServer',
  'fundedSeed',
  'companySeed'
];

/** Every missing piece, by the state that resolves it, or null when nothing is missing: one run names them all. */
export function refuseIncompleteSetup(
  present: Partial<CreatePreconditions>,
  /** The pieces this door needs; every door but the company creator needs no company wallet. */
  needed: readonly (keyof CreatePreconditions)[] = PRECONDITIONS
): string | null {
  const missing = PRECONDITIONS.filter((p) => needed.includes(p) && !present[p]);
  if (missing.length === 0) return null;
  const reasons = missing.map((p) => WHAT_IS_MISSING[p]);
  const listed =
    reasons.length === 1
      ? reasons[0]
      : reasons.slice(0, -1).join(';\n\n  ') + ';\n\n  and ' + reasons[reasons.length - 1];
  return (
    'a company cannot be created from this machine yet:\n\n  ' +
    listed +
    '.\n\nNothing has been deployed and nothing has been spent.'
  );
}

/**
 * A refusal unless there is one signer at threshold one: the contract seats only its first signer, so more names would
 * deploy a company whose record and chain disagree about its signers.
 */
export function refuseUnseatableCompany(signerCount: number, threshold: number): string | null {
  if (signerCount < 1) {
    return (
      'a company needs a founding signer. The first seat is created by the contract ' +
      'itself, and a company deployed without one can never have a signer added, because ' +
      'adding one requires an existing signer to ask.'
    );
  }
  if (signerCount > 1) {
    return (
      `this door can seat one signer and was given ${signerCount}. The contract creates ` +
      "the founding signer's seat; every seat after it is raised, approved and added by that signer " +
      'from their own device, and there is no screen for that yet. Start the company with ' +
      'its founding signer alone.'
    );
  }
  if (!Number.isInteger(threshold) || threshold !== 1) {
    return (
      `a company with one signer cannot have a threshold of ${threshold}. It would be ` +
      'unable to reach its own bar and unable to lower it, because lowering it needs the bar ' +
      'to be met first.'
    );
  }
  return null;
}

/** What the door found after it created a company. */
export interface CreatedCompany {
  readonly accountId: string;
  /** The address the chain assigned, as the product recorded it. */
  readonly recordedAddress: string | null;
  /** What the record says wrote it. Only a chain's counts. */
  readonly addressSource: string | null;
  /** Which boundary wrote the record. */
  readonly wiring: string | null;
}

/**
 * Null when the record carries a chain-assigned address written by the chain boundary; the refusal otherwise, since
 * an address alone cannot be told from one a process invented.
 */
export function refuseUnprovenCompany(c: CreatedCompany): string | null {
  if (!c.recordedAddress) {
    return (
      `the company "${c.accountId}" was created and no contract address was recorded ` +
      'against it. The address exists only where the chain assigned it, so a company filed ' +
      'without one cannot be read again by anybody, and there is nothing to look up.'
    );
  }
  if (c.addressSource !== 'chain') {
    return (
      `the company "${c.accountId}" has an address that no chain assigned ` +
      `(recorded as "${c.addressSource ?? 'nothing'}"). An address a process invented for ` +
      'itself is not a contract, and reading a company at one shows the same balances and ' +
      'the same rounds to everybody.'
    );
  }
  if (c.wiring !== 'chain') {
    return (
      `the company "${c.accountId}" was written by "${c.wiring ?? 'nothing'}" rather than ` +
      'by the chain boundary. A record is read back by the word it carries, so a company ' +
      'marked otherwise cannot be shown beside one a chain wrote.'
    );
  }
  return null;
}

/** Whom CREATE-MY-COMPANY seats: the one person signed in (0), nobody (4), or several, listed (5). */
export function theOneSignedIn(ids: readonly string[]): {
  readonly code: 0 | 4 | 5;
  readonly stdout: string;
  readonly stderr: string;
} {
  const [only] = ids;
  if (ids.length === 1 && only !== undefined) return { code: 0, stdout: only, stderr: '' };
  if (ids.length === 0) return { code: 4, stdout: '', stderr: '' };
  return { code: 5, stdout: '', stderr: ids.map((id) => `    ${id}\n`).join('') };
}

/** The line the report ends on, in one place so what a person reads and what a check looks for cannot drift. */
export const CREATED = 'A COMPANY EXISTS ON THE CHAIN, CREATED THROUGH THE PRODUCT.';
export const NOT_CREATED = 'NO COMPANY WAS CREATED. Nothing above this line succeeded.';
/** The ending of a run that asked the chain for the company and failed before it came back: its deploy may have landed. */
export const FEE_MAY_BE_SPENT = 'A FEE MAY HAVE BEEN SPENT. The company was asked of the chain and did not come back.';
/** The ending of a run that created the company and paid for it, then failed after: the door must not be run again. */
export const PARTLY_CREATED = 'A COMPANY WAS CREATED AND SOMETHING AFTER IT FAILED. The fee has been spent.';

/** How far a founding got: nothing asked of the chain yet, the create asked (its deploy may have landed), or created. */
export type Reached =
  | { readonly at: 'nothing-asked' }
  | { readonly at: 'create-asked' }
  | { readonly at: 'created'; readonly accountId: string };

/** The lines a founding that failed ends on, by how far it got, so a run that may have paid never reads as one that did not. */
export function endingAfterAFailure(
  reached: Reached,
  where: { readonly feeRecord: string; readonly databaseDir: string }
): readonly string[] {
  const again = 'another run creates another company and spends another fee.';
  switch (reached.at) {
    case 'nothing-asked':
      return [NOT_CREATED];
    case 'create-asked':
      return [
        FEE_MAY_BE_SPENT,
        '',
        `every fee paid is a line in ${where.feeRecord}, with the company it was for.`,
        'Do not run this again until you have checked that record against the chain:',
        again
      ];
    case 'created':
      return [
        PARTLY_CREATED,
        '',
        `the company is "${reached.accountId}", and it is in the local database in ${where.databaseDir}.`,
        'DO NOT RUN THIS AGAIN until somebody has looked at that record:',
        again
      ];
  }
}
