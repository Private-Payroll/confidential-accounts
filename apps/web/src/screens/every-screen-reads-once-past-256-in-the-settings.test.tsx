// @vitest-environment jsdom
/* The settings pages read one request more of the newest versions per 256 records named past the first 256, nothing else more,
 * on the 520-person company the other pages are counted on; apart so that each file runs in time. */
import { aCompanyOf } from './company-harness.test-support.js';
import { SCREEN_PINS } from './screen-count-pins.test-support.js';
import { inTheSettings, screensCountedOn } from './screen-counts.test-support.js';

/* The records are anchored in eight batches so that none carries more than the 256 the anchor reads in one request. */
const company = aCompanyOf({ people: 520, vendors: 4, vaults: 4, proposals: 2, anchoredBatches: 8 });

screensCountedOn(company, {
  pins: SCREEN_PINS,
  more: { 'route POST /api/accounts/:record/manifest/newest': 2 },
  only: inTheSettings,
  labels: ['at the first size', 'with 520 people']
});
