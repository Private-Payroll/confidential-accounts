/** The company door's refusals watched firing over plain values: the door spends a fee, so it is never run here. */
import { describe, expect, it } from 'vitest';

import {
  CREATED,
  type CreatePreconditions,
  endingAfterAFailure,
  FEE_MAY_BE_SPENT,
  NOT_CREATED,
  PARTLY_CREATED,
  PRECONDITIONS,
  refuseIncompleteSetup,
  refuseUnprovenCompany,
  refuseUnseatableCompany,
  theOneSignedIn
} from './create-company-rules.js';

const ready = (over: Partial<CreatePreconditions> = {}): CreatePreconditions => ({
  fundedSeed: true,
  companySeed: true,
  maintenanceAuthority: true,
  compiledContract: true,
  proofServer: true,
  ...over
});

describe('what has to be arranged before anything is spent', () => {
  it('says nothing at all when everything is there', () => {
    expect(refuseIncompleteSetup(ready())).toBeNull();
  });

  it('names EVERY missing piece and not the first one', () => {
    /* RED WHEN the filter becomes a `find`, or the loop returns inside its first turn: every missing piece is named. */
    const said = refuseIncompleteSetup(
      ready({
        maintenanceAuthority: false,
        fundedSeed: false,
        proofServer: false
      })
    )!;
    expect(said).toMatch(/who may change which proofs/);
    expect(said).toMatch(/no proof server is reachable/);
    expect(said).toMatch(/holds no funded wallet/);
  });

  it('names them in the order the work happens', () => {
    /* RED WHEN PRECONDITIONS is reordered so the wallet comes before the authority and the compile. */
    expect(PRECONDITIONS[0]).toBe('maintenanceAuthority');
    expect(PRECONDITIONS.indexOf('compiledContract')).toBeLessThan(PRECONDITIONS.indexOf('fundedSeed'));
  });

  it('says plainly that nothing was spent', () => {
    /* RED WHEN the closing sentence, that nothing was spent, is dropped. */
    expect(refuseIncompleteSetup(ready({ fundedSeed: false }))!).toMatch(
      /nothing has been deployed and nothing has been spent/i
    );
  });

  it('does not send a reader to a file or a command', () => {
    // The person running this is not the person who wrote the paths.
    // RED WHEN: a path, a door name or a command line is put into a reason.
    for (const p of PRECONDITIONS) {
      const said = refuseIncompleteSetup(ready({ [p]: false } as Partial<CreatePreconditions>))!;
      expect(said, `the reason for ${p} names something to type`).not.toMatch(/\.command|\.json|npm run|npx |\.seed\b/);
    }
  });
});

describe('what this path can seat', () => {
  it('accepts one signer at threshold one', () => {
    expect(refuseUnseatableCompany(1, 1)).toBeNull();
  });

  it('refuses more than one rather than seating the first and dropping the rest', () => {
    /* RED WHEN the `> 1` branch is removed or made a warning: the record would say three signers and the chain one. */
    expect(refuseUnseatableCompany(3, 2)).toMatch(/can seat one signer and was given 3/);
  });

  it('refuses none, because a company with no seat can never gain one', () => {
    /* RED WHEN the `< 1` branch is removed: with no signer there is nobody to seat the first. */
    expect(refuseUnseatableCompany(0, 1)).toMatch(/needs a founding signer/);
  });

  it('refuses a bar one signer cannot reach', () => {
    /* RED WHEN the threshold branch is dropped, or written as `< 1`: a one-signer company at five cannot lower it. */
    expect(refuseUnseatableCompany(1, 5)).toMatch(/cannot have a threshold of 5/);
    expect(refuseUnseatableCompany(1, 0)).not.toBeNull();
  });

  it('and a threshold that is not a whole number is not a rule', () => {
    // RED WHEN: `Number.isInteger` is dropped. `NaN !== 1` is true so this one
    // survives that, but `1.0000001` and `1.5` do not.
    expect(refuseUnseatableCompany(1, 1.5)).not.toBeNull();
    expect(refuseUnseatableCompany(1, Number.NaN)).not.toBeNull();
  });
});

describe('what counts as proof that a company was created', () => {
  const created = {
    accountId: 'acc_one',
    recordedAddress: '00'.repeat(32),
    addressSource: 'chain',
    wiring: 'chain'
  };

  it('accepts a company a chain assigned an address to', () => {
    expect(refuseUnprovenCompany(created)).toBeNull();
  });

  it('refuses a company with no address, because nobody can ever read it again', () => {
    /* RED WHEN the address check is removed: a contract nothing can find. */
    expect(refuseUnprovenCompany({ ...created, recordedAddress: null })).toMatch(/no contract address was recorded/);
  });

  it('refuses an address no chain assigned, which is the whole point of the check', () => {
    /* RED WHEN the addressSource check is removed, or loosened to a truthiness test (the value below is truthy). */
    expect(refuseUnprovenCompany({ ...created, addressSource: 'simulated' })).toMatch(/no chain assigned/);
    expect(refuseUnprovenCompany({ ...created, addressSource: null })).toMatch(/no chain assigned/);
  });

  it('refuses a record another boundary wrote', () => {
    /* RED WHEN the wiring check is removed: a record is read back by the word it carries. */
    expect(refuseUnprovenCompany({ ...created, wiring: 'simulated' })).toMatch(/rather than by the chain boundary/);
  });

  it('has a third answer for a company that WAS created and then something failed', () => {
    /* RED WHEN PARTLY_CREATED is deleted, or reads as one of the other two: a paid-for company is not "nothing". */
    expect(PARTLY_CREATED).toMatch(/was created/i);
    expect(PARTLY_CREATED).toMatch(/spent/i);
    expect(PARTLY_CREATED, 'the middle answer reads as the failing one').not.toContain(NOT_CREATED);
    expect(PARTLY_CREATED, 'the middle answer reads as the succeeding one').not.toContain(CREATED);
  });

  it('and the two verdict lines cannot be mistaken for each other', () => {
    /* RED WHEN either ending becomes a substring of the other. */
    expect(NOT_CREATED).not.toContain(CREATED);
    expect(CREATED).not.toContain(NOT_CREATED);
  });
});

describe('how a founding that failed ends, by how far it got', () => {
  const where = { feeRecord: '/m/.midnight/preprod/sponsored-fees.jsonl', databaseDir: '/h/postgres/preprod' };

  // RED WHEN a run that failed before asking the chain for anything says more than that nothing was created.
  it('says nothing was created when it failed before the chain was asked for the company', () => {
    expect(endingAfterAFailure({ at: 'nothing-asked' }, where)).toEqual([NOT_CREATED]);
  });

  // RED WHEN a run that asked the chain for the company and failed before it came back says nothing succeeded.
  it('says a fee may have been spent, names the fee record and says not to run again, once the chain was asked', () => {
    const said = endingAfterAFailure({ at: 'create-asked' }, where);
    expect(said[0]).toBe(FEE_MAY_BE_SPENT);
    expect(FEE_MAY_BE_SPENT).toMatch(/^A FEE MAY HAVE BEEN SPENT/u);
    expect(said.join('\n')).toContain(where.feeRecord);
    expect(said.join('\n')).toMatch(/do not run this again until you have checked/iu);
    expect(said.join('\n')).not.toMatch(/nothing (above this line )?succeeded|no company was created/iu);
  });

  // RED WHEN a run that created the company and then failed reads as one that may not have, or as one that made nothing.
  it('names the company and its database and says not to run again, once the company was created', () => {
    const said = endingAfterAFailure({ at: 'created', accountId: 'acc_made' }, where);
    expect(said[0]).toBe(PARTLY_CREATED);
    expect(said.join('\n')).toContain('"acc_made"');
    expect(said.join('\n')).toContain(where.databaseDir);
    expect(said.join('\n')).toMatch(/DO NOT RUN THIS AGAIN/u);
    expect(said.join('\n')).not.toContain(NOT_CREATED);
  });
});

describe('whom CREATE-MY-COMPANY seats', () => {
  // RED WHEN the door is handed a person to seat while nobody, or more than one person, is signed in.
  it('is the one person signed in, and never a choice among several or none', () => {
    expect(theOneSignedIn(['usr_a'])).toEqual({ code: 0, stdout: 'usr_a', stderr: '' });
    expect(theOneSignedIn([])).toEqual({ code: 4, stdout: '', stderr: '' });
    expect(theOneSignedIn(['usr_a', 'usr_b'])).toEqual({ code: 5, stdout: '', stderr: '    usr_a\n    usr_b\n' });
  });
});
