/** Which wallet a site is offered first; the choice stays the person's. */
import type { NewDisclosure, Profile } from 'midnight-identity/profile/model';
import { emptyProfile, grantTo, recordAddressShown, recordDisclosure } from 'midnight-identity/profile/model';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it } from 'vitest';

import { alsoUsedBy, chooseSlot, OFFER_ORDER, originsOfSlot } from './slot-choice.js';
import { MAIN_ACCOUNT, SUBWALLET_ACCOUNTS, WALLET_ACCOUNTS } from './subwallets.js';

const NOW = 1_755_000_000_000;
const siteAt = (origin: string) => ({ origin, name: origin, rdns: origin });
const to = (profile: Profile, origin: string, subwallet: number): Profile =>
  grantTo(profile, siteAt(origin), subwallet, [], NOW);
const [first = -1, second = -1] = SUBWALLET_ACCOUNTS;

describe('the wallet a site is offered', () => {
  it('is one nobody has, and the main wallet last', () => {
    expect(OFFER_ORDER[0]).toBe(first);
    /* RED WHEN: an employer is offered the wallet where the rest of a person's money lives. */
    expect(OFFER_ORDER.at(-1)).toBe(MAIN_ACCOUNT);
    expect([...OFFER_ORDER].sort((a, b) => a - b)).toEqual([...WALLET_ACCOUNTS].sort((a, b) => a - b));
    expect(chooseSlot(emptyProfile(NOW), 'https://a.example')).toEqual({ account: first, because: 'unused' });
  });

  it('is never the one another site has, while one is unused', () => {
    const one = to(emptyProfile(NOW), 'https://a.example', first);
    expect(chooseSlot(one, 'https://b.example')).toEqual({ account: second, because: 'unused' });
  });

  it('stays the one it has', () => {
    const theirs = OFFER_ORDER[4] ?? -1;
    const one = to(emptyProfile(NOW), 'https://a.example', theirs);
    /* RED WHEN: a company is given a second address, and pays half a salary to each. */
    expect(chooseSlot(one, 'https://a.example')).toEqual({ account: theirs, because: 'already-theirs' });
  });

  it('is the one the site was given, over one whose address it was only shown before', () => {
    const site = siteAt('https://a.example');
    const shown = recordAddressShown(emptyProfile(NOW), site, first, 'an address', NOW);
    expect(chooseSlot(shown, site.origin).account).toBe(first);
    const signed = standIn<NewDisclosure['signed']>({});
    const disclosed: NewDisclosure = { at: NOW, nonce: 'n', kind: 'sign-in', sent: [], declined: [], signed };
    const given = recordDisclosure(shown, site, second, disclosed, NOW);
    /* RED WHEN: a site that pays one wallet is offered another for ever, because it once saw its address. */
    expect(chooseSlot(given, site.origin)).toEqual({ account: second, because: 'already-theirs' });
  });

  it('is said to be shared when every one has gone to somebody', () => {
    const everyOne = OFFER_ORDER.reduce(
      (profile, account, i) => to(profile, `https://site-${i}.example`, account),
      emptyProfile(NOW)
    );
    /* RED WHEN: a person is told that a wallet is fresh when none is left. */
    expect(chooseSlot(everyOne, 'https://new.example')).toEqual({
      account: OFFER_ORDER[0],
      because: 'every-slot-used'
    });
  });

  it('is the same on two devices that hold the same details', () => {
    const profile = to(emptyProfile(NOW), 'https://a.example', 2);
    expect(chooseSlot(profile, 'https://b.example')).toEqual(chooseSlot(profile, 'https://b.example'));
  });
});

it('names everybody who has a wallet but the site that asks', () => {
  const profile = to(to(emptyProfile(NOW), 'https://a.example', 2), 'https://b.example', 2);
  expect(originsOfSlot(profile, 2)).toEqual(['https://a.example', 'https://b.example']);
  expect(alsoUsedBy(profile, 2, 'https://b.example')).toEqual(['https://a.example']);
  expect(alsoUsedBy(profile, 3, 'https://b.example')).toEqual([]);
});
