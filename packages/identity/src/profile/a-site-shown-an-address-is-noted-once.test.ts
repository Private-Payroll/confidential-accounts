import { expect, it } from 'vitest';

import { emptyProfile, grantTo, type Recipient, recordAddressShown } from './model.js';

const NOON = Date.UTC(2026, 0, 5, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const site: Recipient = { origin: 'https://payroll-a.example', name: 'Payroll A', rdns: 'example.payroll-a' };
const other: Recipient = { ...site, origin: 'https://payroll-b.example' };

it('a site that asks at every visit has one line for an address, with its first day and its last', () => {
  let profile = recordAddressShown(emptyProfile(NOON), site, 3, 'address-3', NOON);
  for (let day = 1; day <= 400; day += 1) profile = recordAddressShown(profile, site, 3, 'address-3', NOON + day * DAY);
  /* RED WHEN: each visit adds a line, so the history fills with one site, or the first day it had the address is lost. */
  expect(profile.grants).toHaveLength(1);
  expect(profile.grants[0]?.shown).toEqual([{ address: 'address-3', first: NOON, last: NOON + 400 * DAY }]);
});

it('a second visit on one day changes nothing at all', () => {
  const once = recordAddressShown(emptyProfile(NOON), site, 3, 'address-3', NOON);
  /* RED WHEN: every visit of a day writes the whole record again. */
  expect(recordAddressShown(once, site, 3, 'address-3', NOON + HOUR)).toBe(once);
});

it('each site, subwallet and address has its own line, and what a site may see stays as it was', () => {
  const agreed = grantTo(emptyProfile(NOON), site, 3, [], NOON);
  let profile = recordAddressShown(agreed, site, 3, 'address-3', NOON);
  profile = recordAddressShown(profile, site, 4, 'address-4', NOON);
  profile = recordAddressShown(profile, other, 3, 'address-3', NOON);
  profile = recordAddressShown(profile, site, 3, 'address-3-elsewhere', NOON + DAY);
  /* RED WHEN: two sites, or two addresses, are taken for one, so one of them is missing from the history. */
  expect(profile.grants.map((g) => [g.recipient.origin, g.subwallet, g.shown?.map((s) => s.address)])).toEqual([
    [site.origin, 3, ['address-3', 'address-3-elsewhere']],
    [site.origin, 4, ['address-4']],
    [other.origin, 3, ['address-3']]
  ]);
  expect(profile.grants[0]?.values).toEqual([]);
  /* RED WHEN: a line is taken from the record as an address is shown. */
  expect(grantTo(profile, site, 3, [], NOON + DAY).grants[0]?.shown).toHaveLength(2);
});
