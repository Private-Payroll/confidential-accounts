/* Choosing the company's own proof server, recorded and in force, reads the same once the company has twice its people,
   vendors, vaults and open proposals. Its pins are written from this run. */
import { describe } from 'vitest';

import { countedOnACompanyOfItsOwn } from './actions-counted-on-a-company-of-their-own.test-support.js';

describe('CHOOSING WHERE PAYMENTS ARE PROVED READS THE SAME AT EVERY SIZE OF THE COMPANY', { timeout: 160_000 }, () => {
  countedOnACompanyOfItsOwn(import.meta.url);
});
