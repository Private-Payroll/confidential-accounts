import { callsIn } from 'vaults-core/testing/a-transaction-the-ledger-built.test-support.js';
import { refusalForStartAccountCall } from 'vaults-core/wiring/calls-moving-nothing.js';
import { describe, expect, it } from 'vitest';

const ACCOUNT = 'cc'.repeat(32);
const OTHER = 'ee'.repeat(32);

describe("a vault's start relayed for the company's account", () => {
  it('pays for one close of an adoption past its time on this account, moving nothing, and no other close', () => {
    // RED WHEN: a close is checked as a call other than this account's closeDeadProposal.
    expect(
      refusalForStartAccountCall(callsIn([[ACCOUNT, 'closeDeadProposal']]), {
        account: ACCOUNT,
        circuit: 'closeDeadProposal'
      })
    ).toBeNull();
    // RED WHEN: a close on another account, or another circuit paid as a close, is relayed.
    expect(
      refusalForStartAccountCall(callsIn([[OTHER, 'closeDeadProposal']]), {
        account: ACCOUNT,
        circuit: 'closeDeadProposal'
      })
    ).toMatch(/Nothing was sent\./u);
    expect(
      refusalForStartAccountCall(callsIn([[ACCOUNT, 'cancel']]), { account: ACCOUNT, circuit: 'closeDeadProposal' })
    ).toMatch(/Nothing was sent\./u);
  });
});
