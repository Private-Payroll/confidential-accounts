/** The words a proposal is shown with once the chain closed it because nothing could carry it out any longer. */
import { describe, expect, it } from 'vitest';

import { ENGLISH } from '../english.test-support.js';

describe('a proposal the closing call closed', () => {
  it('is said without a cause the chain read does not tell', () => {
    // RED WHEN: it is said as its time running out, untrue of a run no approval can save or a change a removal voided.
    expect(ENGLISH['proposals.status.expired']).not.toMatch(/time|expired/iu);
  });
});
