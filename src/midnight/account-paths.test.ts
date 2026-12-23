// Every path of a company's routes is built under `accountPath`, with one rule for the company's part.
import { readFileSync } from 'node:fs';

import { accountPath, readPaths } from 'vaults-core/midnight/account-paths.js';
import { manifestPaths } from 'vaults-core/midnight/record-manifest.js';
import { companyWirePaths, wirePaths } from 'vaults-core/midnight/sealed-record-wire.js';
import { describe, expect, it } from 'vitest';

import { sourcesIn } from '../testing/table-writes.js';

const VAULT = 'ab'.repeat(32);

describe("a company's paths", () => {
  it('ARE EACH UNDER THE ONE PATH OF THE COMPANY, ITS PART ENCODED THE SAME WAY BY EVERY BUILDER', () => {
    // RED WHEN: a path builder treats the company's part by another rule than `accountPath`'s.
    for (const company of ['acc_1', 'a b/c']) {
      const built = [
        ...Object.values(readPaths).map((path) => path(company)),
        ...Object.values(manifestPaths).map((path) => path(company)),
        wirePaths.newest(company, VAULT, 'pool'),
        wirePaths.versions(company, VAULT, 'pool'),
        wirePaths.one(company, VAULT, 'pool', 1),
        companyWirePaths.newest(company, 'vendor', 'v1'),
        companyWirePaths.versions(company, 'vendor', 'v1'),
        companyWirePaths.one(company, 'vendor', 'v1', 1)
      ];
      for (const path of built) expect(path.startsWith(`${accountPath(company)}/`), path).toBe(true);
    }
    expect(accountPath('a b/c')).toBe('/api/accounts/a%20b%2Fc');
  });

  it("ARE SPELLED BY NO SHIPPED FILE BUT `accountPath`'S OWN", () => {
    // RED WHEN: a shipped file builds a company's path by hand instead of through `accountPath`.
    const root = new URL('../..', import.meta.url).pathname;
    const byHand = sourcesIn(root)
      .filter((f) => !f.includes('.test-support.') && f !== 'packages/core/src/midnight/account-paths.ts')
      .filter((f) => readFileSync(root + f, 'utf8').includes('/api/accounts/${'));
    expect(byHand).toStrictEqual([]);
  });
});
