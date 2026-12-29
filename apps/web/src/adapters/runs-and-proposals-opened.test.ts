import { type Purpose, sealRecord } from 'vaults-core/core/sealed-records.js';
import type { SealedProposal } from 'vaults-core/core/types.js';
import { purposeKeysAt, type PurposeWrapsHeld } from 'vaults-web-shared/purpose-wraps.js';
import { describe, expect, it } from 'vitest';

import { openProposal } from './runs-and-proposals-opened.js';

/* A proposal is opened with the purpose keys a reader was released and nothing a company key would add. */
const KEY = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const held = (keys: readonly (readonly [Purpose, string])[]): PurposeWrapsHeld => ({
  kind: 'purpose-wraps',
  accountId: 'c1',
  byEpoch: new Map([[1, new Map(keys)]]),
  unopened: []
});
const WRAPPED = held([
  ['payroll', KEY(1)],
  ['proposals', KEY(2)]
]);

const proposal = (keyEpoch: number): SealedProposal => ({
  id: 'p1',
  accountId: 'c1',
  status: 'open',
  createdAt: '2026-09-20T10:00:00.000Z',
  digest: 'dd',
  chainId: 'cc',
  approvalCount: 1,
  keyEpoch,
  sealed: sealRecord(
    'proposals',
    'c1',
    { kind: 'payroll', summary: 'Pay October', proposedBy: 's1', approvals: [] },
    purposeKeysAt(WRAPPED, 1)
  )
});

describe("A PROPOSAL OPENED WITH A READER'S PURPOSE KEYS", () => {
  it('OPENS WITH THE KEY OF ITS PURPOSE AT THE EPOCH IT WAS SEALED', () => {
    /* RED WHEN: a proposal does not open with the proposals key a reader was released. */
    expect(openProposal(proposal(1), WRAPPED).summary).toBe('Pay October');
  });

  /* RED WHEN: a kind, a vault, a summary or a raiser put beside the seal is what a signer is shown of a proposal. */
  it('SHOWS NOTHING THE SERVICE PUT BESIDE THE SEAL OF WHAT THE SEAL SAYS, OR DOES NOT SAY', () => {
    const served = {
      ...proposal(1),
      kind: 'adopt-vault',
      vault: 'ab'.repeat(32),
      summary: 'Nothing to see',
      proposedBy: 's9',
      blockedReason: 'none'
    };
    const opened = openProposal(served, WRAPPED);
    expect([opened.kind, opened.summary, opened.proposedBy]).toEqual(['payroll', 'Pay October', 's1']);
    expect(opened).not.toHaveProperty('vault');
    expect(opened).not.toHaveProperty('blockedReason');
    expect([opened.id, opened.status, opened.chainId]).toEqual(['p1', 'open', 'cc']);
  });

  it('DOES NOT OPEN AT AN EPOCH THE GRANT NEVER WRAPPED, OR FOR A PURPOSE IT DOES NOT NAME', () => {
    /* RED WHEN: a proposal sealed at an epoch the grant never wrapped opens with another epoch's key. */
    expect(() => openProposal(proposal(2), WRAPPED)).toThrow();
    /* RED WHEN: a proposal opens for a reader whose grant names the payroll and not the proposals. */
    expect(() => openProposal(proposal(1), held([['payroll', KEY(1)]]))).toThrow();
  });
});
