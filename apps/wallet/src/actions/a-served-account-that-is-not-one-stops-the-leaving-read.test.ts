/** The leaving read's roster stops on an account served as something else, where a roster not believed reads as none. */
import { drawCompanyLabel } from 'midnight-identity/profile/company-label';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AccountNotServed, RosterNotBelieved } from '../../../../packages/web-shared/src/roster-here.js';
import { ACCOUNT, aCompanyKeyHere, aCompanyReachServing, judgesServing } from './a-company-reach.test-support.js';
import { leavingReadsOf } from './leaving-read-in-the-wallet.js';

const NOT_AN_ACCOUNT = new AccountNotServed({ cause: new z.ZodError([]) });

/** The roster the leaving read hands the company's directory, when the reach's roster read fails with `refusal`. */
const rosterTheDirectoryIsHanded = (refusal: Error) => {
  const handed: { roster?: () => Promise<unknown> } = {};
  leavingReadsOf(
    aCompanyReachServing({
      accountId: 'acc_1',
      label: drawCompanyLabel(),
      account: ACCOUNT,
      seat: {
        signerId: 's1',
        signingSecret: '01'.repeat(32),
        wrappingSecret: '02'.repeat(32),
        blinding: '03'.repeat(32),
        scope: 'ab'.repeat(32)
      },
      leaf: 'aa'.repeat(32),
      companyKey: '11'.repeat(32),
      companyKeys: aCompanyKeyHere(),
      roster: () => Promise.reject(refusal),
      judges: judgesServing({
        directoryHereFor: (_id, _label, _account, _keys, roster) => {
          handed.roster = roster;
          return async () => Promise.reject(new Error('the directory is not read here'));
        },
        leavesFor: () => async () => []
      })
    })
  );
  if (handed.roster === undefined) throw new Error('the leaving read handed the directory no roster');
  return handed.roster;
};

describe("THE LEAVING READ'S ROSTER, WHEN THE SERVICE SERVES SOMETHING ELSE FOR THE ACCOUNT", () => {
  it('throws the refusal on, where a roster not believed is read as no signers', async () => {
    /* RED WHEN: the account's own refusal is read as a roster nobody holds, so the leaving read carries on over nobody. */
    await expect(rosterTheDirectoryIsHanded(NOT_AN_ACCOUNT)()).rejects.toBe(NOT_AN_ACCOUNT);
    const notBelieved = new RosterNotBelieved('not believed', null, null);
    await expect(rosterTheDirectoryIsHanded(notBelieved)()).resolves.toEqual({ signers: [] });
  });
});
