/* Every action reads on a company of the first size exactly what is pinned for it, step by step, and files exactly the records it changes. */
import { ACTION_PINS_ASKED } from './action-count-asked-pins.test-support.js';
import { ACTION_PINS } from './action-count-pins.test-support.js';
import { actionsCountedOn } from './action-counts.test-support.js';
import { aCompanyOf } from './company-harness.test-support.js';

const company = aCompanyOf({ people: 3, vendors: 2, vaults: 2, proposals: 1 });

actionsCountedOn(import.meta.url, company, { reads: ACTION_PINS, asked: ACTION_PINS_ASKED }, ['pinned', 'now'], {
  name: 'ACTION_PINS',
  about:
    'The company at its first size: three people, two vendors, two vaults and one open proposal, in one anchored batch.'
});
