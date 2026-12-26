/* Reads on a company of more than 256 people match the four-batch company, plus one request per 256 records a request names. */
import { ACTION_PINS_FOUR_BATCHES_ASKED } from './action-count-four-batches-asked-pins.test-support.js';
import { ACTION_PINS_FOUR_BATCHES } from './action-count-four-batches-pins.test-support.js';
import { actionsCountedOn } from './action-counts.test-support.js';
import { aCompanyOf } from './company-harness.test-support.js';

/* Anchored in four batches, as the company its reads are held to was. */
const company = aCompanyOf({ people: 300, vendors: 4, vaults: 4, proposals: 2, anchoredBatches: 4 });

/* Repairing the company key asks for every record six times (its first read, the check before each of its three writes, and the two around the call it sends: before a fee payer is asked, and before the person's own DUST pays), each in parts of 256: one request more each for the 300 people. */
const NEWEST = 'route POST /api/accounts/:record/manifest/newest';
const REPAIR = ACTION_PINS_FOUR_BATCHES['repair-company-key']!.map((step, i) =>
  i === 2 ? { ...step, [NEWEST]: step[NEWEST]! + 6 } : step
);

actionsCountedOn(
  import.meta.url,
  company,
  { reads: { ...ACTION_PINS_FOUR_BATCHES, 'repair-company-key': REPAIR }, asked: ACTION_PINS_FOUR_BATCHES_ASKED },
  ['with 6 people', 'with 300 people']
);
