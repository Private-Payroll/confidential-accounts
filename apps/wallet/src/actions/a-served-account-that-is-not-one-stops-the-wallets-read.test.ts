/** A company's account served as something that is not an account stops the wallet's read; it is not read as no roster. */
import { AccountNotServed, RosterNotBelieved } from 'vaults-web-shared/roster-here.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { rosterOrNone } from './company-reach.js';

const NOT_AN_ACCOUNT = new AccountNotServed({ cause: new z.ZodError([]) });

describe("THE WALLET'S ROSTER READ, WHEN THE SERVICE SERVES SOMETHING ELSE FOR THE ACCOUNT", () => {
  // RED WHEN the account's own refusal is read as a roster this device does not believe, and the step carries on.
  it('throws the refusal on, where a roster not believed is read as no signers', async () => {
    await expect(rosterOrNone(() => Promise.reject(NOT_AN_ACCOUNT))()).rejects.toBe(NOT_AN_ACCOUNT);
    const notBelieved = new RosterNotBelieved('not believed', null, null);
    await expect(rosterOrNone(() => Promise.reject(notBelieved))()).resolves.toEqual({ signers: [] });
  });
});
