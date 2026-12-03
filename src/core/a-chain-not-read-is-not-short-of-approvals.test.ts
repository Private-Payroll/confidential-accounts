/** What the company's own policy answers when the chain's count of approvals was not read. */
import { describe, expect, it } from 'vitest';

import type { AssetId } from './assets.js';
import { evaluatePolicy } from './company-policy.js';
import type { Account } from './types.js';

const account: Account = {
  id: 'acc_1',
  name: 'Acme',
  signers: [],
  policy: { limitsByRole: {} },
  wrappedKeys: [],
  recovery: { signerIds: [], threshold: 1 },
  createdAt: ''
};

describe('a chain that was not read', () => {
  it('stays unknown, never short of approvals with a count nobody read', () => {
    /* RED WHEN an unread chain is answered as a short count. */
    for (const why of ['no-status', 'not-open'] as const) {
      expect(evaluatePolicy(account, 'GBP' as AssetId, 1n, 'admin', { state: 'unknown', why })).toEqual({
        blocked: false,
        approval: { state: 'unknown', why }
      });
    }
  });
});
