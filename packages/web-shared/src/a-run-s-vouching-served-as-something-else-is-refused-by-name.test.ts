/** A run's vouching read from an account or proposals list the service served as something else stops by name, filing nothing. */
import { describe, expect, it } from 'vitest';

import { payKeyCircuitsHere } from '../../../src/midnight/pay-key-commitment.js';
import { aSealedAccount } from '../../../src/testing/a-sealed-account-of-members.js';
import { holdersAdopting } from '../../../src/testing/account-holders-adopting.js';
import { accountAddressFrom } from '../../../src/testing/branded-ids.js';
import { readRoutesOver } from '../../../src/testing/service-routes-in-memory.js';
import { NOTHING_FILED } from '../../../src/testing/writes-over-a-send.js';
import { companyJudges, VOUCHING_NOT_READ } from './company-judges.js';
import { companyViewFor } from './company-view.js';
import type { HoldersOnPage } from './company-view-judges.js';
import { AnchorNotMade } from './records-as-anchored.js';
import { serviceSource } from './records-source.js';
import { treeKeptInMemory } from './tree-kept-here.js';

const CO = 'acc_vouched';
const neverAsked = (door: string) => (): never => {
  throw new Error(`this test's judges are never asked for ${door}`);
};
const neverRead = (what: string) => async (): Promise<never> => {
  throw new Error(`this test's company is never read for ${what}`);
};

/** The judges of a company whose service answers its account and proposals with what each test serves, keeping every call. */
const judgesServing = (served: { readonly account: unknown; readonly proposals: unknown }) => {
  const called: string[] = [];
  const judges = companyJudges({
    payKeyCircuits: payKeyCircuitsHere,
    view: (companyId) =>
      companyViewFor<HoldersOnPage>(
        serviceSource(
          readRoutesOver(async (path, init) => {
            called.push(`${init?.method ?? 'GET'} ${path}`);
            if (path === `/api/accounts/${CO}`) return served.account;
            if (path === `/api/accounts/${CO}/proposals`) return served.proposals;
            throw new Error(`this test's service serves no ${path}`);
          }, NOTHING_FILED),
          companyId
        ),
        {
          holders: async () => ({ ...holdersAdopting([]), account: accountAddressFrom('b7'.repeat(32)) }),
          onChain: neverRead('the anchors'),
          builder: { anchorHeads: neverRead('the heads') },
          kept: () => treeKeptInMemory()
        },
        neverRead('held records')
      ),
    indexer: neverAsked('an indexer'),
    builder: neverAsked('a builder'),
    keysFor: neverAsked("this device's seat"),
    servedKeyFor: neverAsked("the service's key"),
    released: neverAsked('a released key'),
    askReleased: neverAsked('a released key asked for'),
    treeKept: neverAsked('the kept tree'),
    openAccount: neverAsked('an account opened'),
    seatsAdmittedFor: neverAsked('the seats admitted'),
    noAccount: neverAsked('a company with no account')
  });
  return { called, runs: () => judges.vouchingFor(CO).runs(['ab'.repeat(32)]) };
};

describe("A RUN'S VOUCHING SERVED AS SOMETHING ELSE", () => {
  // RED WHEN a served account or proposals list that is not one reaches the page as its reader's own error.
  it('is refused as not anchored with its sentence, for the account and for the proposals, and nothing is filed', async () => {
    const said = `the company's records were not anchored: ${VOUCHING_NOT_READ}.`;
    const notAnAccount = judgesServing({ account: { id: CO, signers: 'not a list' }, proposals: [] });
    const notProposals = judgesServing({
      account: { ...aSealedAccount(CO, []), roster: null },
      proposals: [{ id: 'prop_1', status: 'not a status' }]
    });
    for (const served of [notAnAccount, notProposals]) {
      const refused = await served.runs().catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(AnchorNotMade);
      expect(refused instanceof AnchorNotMade && [refused.message, refused.cause instanceof Error]).toEqual([
        said,
        true
      ]);
      expect(served.called.filter((c) => !c.startsWith('GET '))).toEqual([]);
    }
  });
});
