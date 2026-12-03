// @vitest-environment jsdom
/* Every page outside the settings reads the same however many runs, paid runs, one-off payments and spending policies the
 * company holds, opened twice on a device that has checked it and the second opening counted. */
import { aCompanyOf } from './company-harness.test-support.js';
import { inTheSettings, MONEY_FIRST, screensCountedAsMoneyGrows } from './screen-counts.test-support.js';

const company = aCompanyOf(MONEY_FIRST);

screensCountedAsMoneyGrows(company, (page) => !inTheSettings(page));
