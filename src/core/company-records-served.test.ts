/** The company's account and proposals read off a service's answer: each read whole, or refused. */
import { describe, expect, it } from 'vitest';

import { servedAccountOf, servedProposalsOf } from './company-records-served.js';
import { ROSTER_ID } from './roster-record.js';

const SEALED = { iv: '00', tag: '', body: '00' };
const roster = (company: string) => ({
  company,
  kind: 'roster',
  id: ROSTER_ID,
  version: 1,
  keyEpoch: 0,
  sealed: SEALED,
  wrapped: []
});
const account = (served: unknown) => ({
  id: 'acc_x',
  createdAt: '2026-11-01T00:00:00.000Z',
  keyEpoch: 0,
  signerCount: 1,
  memberUserIds: [],
  pendingSigners: [],
  wrappedKeys: [],
  inboxPublicKey: 'ab'.repeat(32),
  sealedPolicy: SEALED,
  roster: served
});

const proposal = (status: string) => ({
  id: 'prp_1',
  accountId: 'acc_x',
  status,
  createdAt: '2026-11-01T00:00:00.000Z',
  digest: 'a0'.repeat(32),
  chainId: 'b0'.repeat(32),
  approvalCount: 0,
  keyEpoch: 0,
  sealed: SEALED
});

describe("A COMPANY'S RECORDS ARE READ OFF THE SERVICE'S ANSWER WHOLE", () => {
  it("reads an account with this company's roster, or with none yet", () => {
    expect(servedAccountOf(account(roster('acc_x'))).roster).toEqual(roster('acc_x'));
    expect(servedAccountOf(account(null)).roster).toBeNull();
  });

  it("refuses an account whose roster is not this company's roster record", () => {
    /* RED WHEN: the served roster is taken as any record, not read as this company's roster. */
    expect(() => servedAccountOf(account(roster('acc_y')))).toThrow(
      'the roster served is not one: it is a record for another company, kind or id than the one it is filed as'
    );
  });

  it('refuses a proposal whose status is not one a proposal has', () => {
    expect(servedProposalsOf([proposal('open')])).toHaveLength(1);
    /* RED WHEN: a proposal's status is read as any text. */
    expect(() => servedProposalsOf([proposal('proposed')])).toThrow();
  });
});
