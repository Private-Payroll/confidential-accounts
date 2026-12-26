import type { SealedProposal } from 'vaults-core/core/types.js';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { RecordWithheld } from 'vaults-web-shared/sealed-store-refusals.js';
import { kindAsked, listedHere } from 'vaults-web-shared/vault-page-doors.js';

import { governanceRecordsFor } from './company-doors-of-the-step.js';
import { type CompanyReach } from './company-reach.js';
import { codeOfError, StepRefused, type Words } from './definition.js';
import { ActionStopped } from './run.js';

/*
 * The company's proposals and the seats the chain holds now, read together for an act on a signer's invitation. A proposal
 * the service left out refuses the read (`listedHere`), so no invitation is judged on a list cut short.
 */

/**
 * The proposals, set-aside ones included, and the seats the chain holds now. Refuses in the act's own words: `withheld`
 * when the service kept back a record the anchor names, `not-read` when the records or the chain could not be read.
 */
export async function proposalsAndSeatsOf(
  r: CompanyReach,
  why: (key: string, values?: Readonly<Record<string, string | number>>) => Words
): Promise<{ readonly proposals: readonly SealedProposal[]; readonly onTheChain: readonly string[] }> {
  const records = governanceRecordsFor(r);
  try {
    const here = await records.directory(kindAsked('proposal'));
    const listed = listedHere(here, 'proposal', await records.proposals!(), 'proposal');
    return { proposals: [...listed, ...listed.setAside], onTheChain: here.holders.seats };
  } catch (e) {
    if (e instanceof StepRefused || e instanceof ActionStopped) throw e;
    const says = messageOf(e);
    if (e instanceof RecordWithheld) throw new StepRefused(why('withheld', { says }), codeOfError(e));
    throw new StepRefused(why('not-read', { says }), codeOfError(e));
  }
}
