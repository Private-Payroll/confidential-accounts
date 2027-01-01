/** The details of a file meet those that are here: nothing here is undone, and who was given what is never forgotten. */
import { expect, it } from 'vitest';

import { WalletKinds } from '../store/index.js';
import { emptyProfile, recordAddressShown, recordRelease } from './model.js';

const { meet } = WalletKinds.profile;
const recipient = { origin: 'https://app.example', name: 'App', rdns: 'example.app' };
const other = { ...recipient, origin: 'https://other.example' };
const DAY = 86_400_000;
const detail = (id: string) => ({
  id,
  about: 'name',
  says: { of: 'value', value: id },
  label: '',
  asserted: { by: 'self', formerly: null },
  definitionVersion: 1
});
const sent = (nonce: string, at: number) => ({ at, nonce, kind: null, sent: [], declined: [], signed: null });
const grant = (values: readonly string[], disclosures: readonly object[], more: object = {}) => ({
  recipient,
  subwallet: 0,
  values,
  madeAt: 1,
  disclosures,
  ...more
});
const release = (nonce: string, at: number) => ({ at, nonce, recipient, company: 'c' });

it('come where there are none, though a line was written here since the wallet came back', () => {
  const here = recordAddressShown(emptyProfile(9 * DAY), recipient, 0, 'new', 9 * DAY);
  const file = {
    ...recordAddressShown(emptyProfile(DAY), other, 0, 'old', DAY),
    held: [detail('mine')]
  };
  const met = meet(here, file);
  /* RED WHEN: one address given after the words brought a wallet back keeps every detail of the file out for good. */
  expect(met).toMatchObject({ held: [{ id: 'mine' }], updatedAt: 9 * DAY });
  /* RED WHEN: a site that was shown an address before is not warned of. */
  expect(met).toMatchObject({
    grants: [
      { recipient, shown: [{ address: 'new' }] },
      { recipient: other, shown: [{ address: 'old' }] }
    ]
  });
});

it('stay where there are some, and every line of who was given what is added once', () => {
  const here = {
    ...recordRelease(emptyProfile(5), release('r2', 5), 5),
    held: [detail('here')],
    grants: [grant(['here'], [sent('b', 2)], { shown: [{ address: 'a', first: 3, last: 4 }] })]
  };
  const file = {
    ...recordRelease(recordRelease(emptyProfile(4), release('r1', 1), 1), release('r2', 5), 5),
    held: [detail('old')],
    grants: [
      grant(['old'], [sent('a', 1), sent('b', 2)], {
        shown: [
          { address: 'a', first: 1, last: 2 },
          { address: 'z', first: 1, last: 1 }
        ]
      }),
      { ...grant(['old'], []), recipient: other }
    ]
  };
  expect(meet(here, file)).toEqual({
    ...here,
    /* A box is never ticked for a detail that did not come. */
    grants: [
      grant(['here'], [sent('a', 1), sent('b', 2)], {
        shown: [
          { address: 'a', first: 1, last: 4 },
          { address: 'z', first: 1, last: 1 }
        ]
      }),
      { ...grant([], []), recipient: other }
    ],
    releases: [release('r1', 1), release('r2', 5)]
  });
});

it('lose no line of a site that names itself another way under one origin', () => {
  const twin = { ...recipient, rdns: 'example.app.two' };
  const here = recordAddressShown(emptyProfile(DAY), recipient, 0, 'a', DAY);
  const both = recordAddressShown(recordAddressShown(emptyProfile(DAY), recipient, 0, 'a', DAY), twin, 0, 'b', DAY);
  /* RED WHEN: a page that changed the name it gives itself is never warned of again. */
  expect(meet(here, both)).toMatchObject({ grants: [{ recipient }, { recipient: twin, shown: [{ address: 'b' }] }] });
});

it('are left as they are by a file that has nothing new, and by one that cannot be read', () => {
  const here = {
    ...recordRelease(emptyProfile(5), release('r2', 5), 5),
    held: [detail('here')],
    grants: [grant(['here'], [sent('b', 2)])]
  };
  for (const nothing of [
    here,
    { ...here, held: [detail('old')] },
    emptyProfile(1),
    'nonsense',
    { ...here, grants: [7] }
  ])
    expect(meet(here, nothing)).toBe(here);
});
