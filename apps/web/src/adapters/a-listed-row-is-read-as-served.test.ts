// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { aListedCompany } from './listed-company.test-support.js';

describe('a listed company opened from its row', () => {
  /* RED WHEN: a list row that is not an account as the service serves it reaches the judge unread. */
  it('refuses a row that is not an account as served, and reads one that is', async () => {
    const { openedFromRow, openViewOf } = await import('./filing-judge.js');
    const view = openViewOf('c1');
    try {
      await expect(openedFromRow(view, { id: 'c1', createdAt: 'x', signerCount: 1 })).rejects.toThrow();
      await expect(openedFromRow(view, aListedCompany('c1'))).resolves.toBeNull();
    } finally {
      view.end('the test is over');
    }
  });
});
