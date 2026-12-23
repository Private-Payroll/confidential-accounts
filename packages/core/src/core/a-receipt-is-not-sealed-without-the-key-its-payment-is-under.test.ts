/** A receipt is sealed only under the pay key the payment is under, and a device without it says so in plain words. */
import { describe, expect, it } from 'vitest';

import type { Hex } from './crypto.js';
import { assembledRun } from './run-drawing.js';
import { receiptsOf } from './run-raising.js';

describe('the receipts of a raised leg', () => {
  it("are refused, naming no epoch, when this device holds no key of the leg's pay key", () => {
    const run = assembledRun({ runId: 'run_1', accountId: 'acc_1', period: '2026-08', employees: [], payslips: [] });
    const raising = {
      leg: 'leg_1',
      leaves: ['aa'.repeat(32) as Hex],
      closesAt: 1n,
      company: null,
      identity: { accountId: 'acc_1', runId: 'run_1', payKeyEpoch: 3 },
      records: [{ person: 'emp_1', month: '2026-08', kind: 'pay', occurrence: 0 }]
    };
    // RED WHEN: a receipt is sealed under a guessed key, or the refusal names epochs and not the key the payment is under.
    expect(() => receiptsOf(run, new Map(), raising, { company: null, label: null })).toThrow(
      "this device does not hold the company's pay key this payment is under, so no receipt was sealed"
    );
  });
});
