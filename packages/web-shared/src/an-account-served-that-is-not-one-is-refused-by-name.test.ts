/** A company's account served as something that is not an account stops the roster's read by name, and nothing is filed. */
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { ACCOUNT_NOT_READ, AccountNotServed, rosterHere, RosterNotBelieved } from './roster-here.js';
import type { RosterView } from './roster-through-the-view.js';

const notAsked = (): Promise<never> => Promise.reject(new Error('this read is not asked before the account is read'));

/** A view that serves `account` for the company's account and keeps every other read and every write it was asked. */
const viewServing = (account: unknown) => {
  const asked: string[] = [];
  const view: RosterView = {
    account: async () => account,
    list: async (kind) => {
      asked.push(`list ${kind}`);
      return [];
    },
    records: async () => {
      asked.push('records');
      return [];
    },
    manifest: {
      newest: async () => {
        asked.push('newest');
        return [];
      },
      enter: async () => {
        asked.push('enter');
      }
    },
    write: async (batch) => {
      asked.push(...batch.map((w) => `write ${w.to}`));
      return [];
    }
  };
  return { asked, view };
};

describe("A COMPANY'S ACCOUNT SERVED AS SOMETHING ELSE", () => {
  // RED WHEN the served account's own reader error reaches the page in place of the roster's named refusal.
  it('stops the roster read with its own refusal, its sentence and the reader error as its cause, and files nothing', async () => {
    const { asked, view } = viewServing({ id: 'acc_1', signers: 'not a list' });
    const refused = await rosterHere({
      accountId: 'acc_1',
      viewingKey: 'ab'.repeat(32),
      signingSecret: 'cd'.repeat(32),
      label: companyLabelFrom(`co_${'a7'.repeat(32)}`),
      account: accountAddressFrom('ef'.repeat(32)),
      reads: { filings: notAsked, holders: notAsked, anchored: notAsked, leaves: notAsked, retiredOnChain: notAsked },
      entered: { enter: notAsked, signed: notAsked, kept: () => undefined },
      view: { current: () => view }
    }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(AccountNotServed);
    expect(refused).not.toBeInstanceOf(RosterNotBelieved);
    if (!(refused instanceof AccountNotServed)) return;
    expect(refused.message).toBe(ACCOUNT_NOT_READ);
    expect(refused.cause).toBeInstanceOf(ZodError);
    expect(asked).toEqual([]);
  });
});
