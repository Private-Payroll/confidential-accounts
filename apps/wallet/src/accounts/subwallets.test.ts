// @vitest-environment jsdom
/** The wallets this interface offers, their addresses, and the owner each address carries. */
import { TEST_MNEMONIC } from '@midnightntwrk/testkit-js';
import { Buffer as PolyfillBuffer } from 'buffer/';
import { addressFor, DerivationError, identityFromWords } from 'midnight-identity';
import { describe, expect, it } from 'vitest';

import { dustAddressFor } from '../chain/dust.js';
import type { OwnedAddress } from './owned-address.js';
import { ownedAddressFor } from './owned-address.js';
import {
  assertWalletAccount,
  defaultNameOf,
  displayNameOf,
  hueOf,
  isWalletAccount,
  MAIN_ACCOUNT,
  OFFERED_UP_FRONT,
  SUBWALLET_ACCOUNTS,
  WALLET_ACCOUNTS
} from './subwallets.js';

/* Node's own Buffer fails the SDK's `instanceof Uint8Array` checks inside jsdom. */
Object.assign(globalThis, { Buffer: PolyfillBuffer });

const hex = (b: Uint8Array): string => PolyfillBuffer.from(b).toString('hex');
const ours = identityFromWords(TEST_MNEMONIC);

describe('the slots', () => {
  it('is the main wallet and accounts 1 to 10, always', () => {
    /* RED WHEN: the list shrinks or leaves a number out: money in what was offered before would no longer be shown. */
    expect(SUBWALLET_ACCOUNTS).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(WALLET_ACCOUNTS).toEqual([MAIN_ACCOUNT, ...SUBWALLET_ACCOUNTS]);
    expect(OFFERED_UP_FRONT).toBeLessThanOrEqual(SUBWALLET_ACCOUNTS.length);
  });

  it('knows what is a wallet and what is not', () => {
    for (const account of WALLET_ACCOUNTS) {
      expect(isWalletAccount(account)).toBe(true);
      expect(() => assertWalletAccount(account)).not.toThrow();
    }
    for (const account of [11, 12, -1, 1.5]) {
      expect(isWalletAccount(account)).toBe(false);
      expect(() => assertWalletAccount(account)).toThrow(/is not a wallet this interface offers/u);
    }
  });

  it('gives every slot a stable name and its own colour', () => {
    expect(defaultNameOf(MAIN_ACCOUNT)).toBe('Main wallet');
    expect(defaultNameOf(1)).toBe('Subwallet 1');
    expect(defaultNameOf(10)).toBe('Subwallet 10');
    expect(displayNameOf(1, { '1': 'Client money' })).toBe('Client money');
    expect(displayNameOf(1, { '1': '   ' })).toBe('Subwallet 1');
    expect(displayNameOf(1, {})).toBe('Subwallet 1');
    expect(new Set(WALLET_ACCOUNTS.map(hueOf)).size).toBe(WALLET_ACCOUNTS.length);
  });
});

describe('the same words in the Lace wallet show the same addresses', () => {
  /* Worked out once from the public test phrase, outside this code, by Lace's own files, and checked against the reference code of
   * Midnight's wallet specification. */
  const IN_LACE = [
    {
      account: 0,
      shielded:
        'mn_shield-addr_preprod1qpc63v0np98f86ycsx0jn6letdrr9gdf92rpkgae43dd2etsv58x3zypyz9t39lq38zr0kxx4v6fug7wack76gkjrqdsgtsxf7800kgnt5jnf',
      unshielded: 'mn_addr_preprod1nqhdatus5d6tvye57q854kdrs6ur2ytsl8yaygzfsdy2e3tvtmeshrjlk2',
      dust: 'mn_dust_preprod1ww6dfltk3kc6shrqcsk48ldzmjedszata6rthu4h3ywgxaak70vxz6y8n07'
    },
    {
      account: 1,
      shielded:
        'mn_shield-addr_preprod120ywur6u9vd2tjl8rczwkgvhy542uk24rz82z5a0weezznvhheyl0fqvc3w0xcuffqql0ad8gk6psthpah556cj0mvnmddruxfchtxs6vcudm',
      unshielded: 'mn_addr_preprod1zvncseu53zxzyr9pgud8e7ufjz48nx3nrxunc7wl2ltexgdxwfmsnkex0c',
      dust: 'mn_dust_preprod1wdyhlvmdj6t7jscc9exaanr250jdhh4efspfqn689g2magkx63j55murfx6'
    },
    {
      account: 2,
      shielded:
        'mn_shield-addr_preprod1nxc4ulr3jssvpwhupd7gtpymhkska8ku9jw3euwerpxss77rvmq5eeqdxf42edmft9wq5xjx9c3dvjpttffjdpakqsg4y655m0jl6fgfjhmvf',
      unshielded: 'mn_addr_preprod1p2yut2f5uxr92uyatlysyv0ln9x74t82kq00zd4wtp3fr088zm0s096vjd',
      dust: 'mn_dust_preprod1wdex6mr5yhyq2cekt6kth20v42cud5kvdl5f2cvm6frhlcev6ts5gy2qx7t'
    },
    {
      account: 10,
      shielded:
        'mn_shield-addr_preprod1dlmuglk2c5ew4t59m6n62yz3tl7lqcd5hg4ap4m7a5xjxxe8a0wvplzx3n73p2lku0pcauk8cumu8rlvcra6k5zrtc2shc89zg0zv3gguuyaa',
      unshielded: 'mn_addr_preprod1ekh4g0g5u5ru4u2tm05qp6semzca7eea2mkt907t9exr3fes67wsmqzvgx',
      dust: 'mn_dust_preprod1dar26efc6sa2mjmp98yxv5z98n5wazy7m8jn52schre4zczgfvtqahkuqk'
    }
  ] as const;

  it.each(IN_LACE)('account $account', ({ account, shielded, unshielded, dust }) => {
    /* RED WHEN: any account's private, public or DUST address is not the one Lace shows, so money paid to it there is unseen here. */
    const owned = ownedAddressFor(ours, account, {}, 'preprod');
    expect(owned.address.bech32).toBe(shielded);
    expect(owned.unshieldedBech32).toBe(unshielded);
    expect(dustAddressFor(ours, account)).toBe(dust);
  });
});

describe('the keys of each slot', () => {
  it('moneyAt(0) is `money`, byte for byte', () => {
    const at0 = ours.moneyAt(0);
    expect(hex(at0.zswap)).toBe(hex(ours.money.zswap));
    expect(hex(at0.dust)).toBe(hex(ours.money.dust));
    expect(hex(at0.night)).toBe(hex(ours.money.night));
  });

  it('derives the same subwallet keys every time, from either door', () => {
    const again = identityFromWords(TEST_MNEMONIC);
    for (const account of SUBWALLET_ACCOUNTS) {
      expect(hex(again.moneyAt(account).zswap)).toBe(hex(ours.moneyAt(account).zswap));
    }
  });

  it('every subwallet is its own wallet: no key or address repeats across slots', () => {
    const seen = new Set<string>();
    const addresses = new Set<string>();
    for (const account of WALLET_ACCOUNTS) {
      const keys = ours.moneyAt(account);
      for (const key of [keys.zswap, keys.dust, keys.night]) {
        expect(key).toHaveLength(32);
        seen.add(hex(key));
      }
      addresses.add(addressFor(keys.zswap, 'preprod').bech32);
    }
    expect(seen.size).toBe(WALLET_ACCOUNTS.length * 3);
    expect(addresses.size).toBe(WALLET_ACCOUNTS.length);
  });

  it('refuses nonsense accounts by name', () => {
    for (const bad of [-1, 1.5, 2 ** 31, Number.NaN]) {
      expect(() => ours.moneyAt(bad)).toThrow(DerivationError);
    }
  });
});

describe('an address and its owner are one value', () => {
  it('an unnamed slot is called by its own name', () => {
    expect(ownedAddressFor(ours, 0, {}, 'preprod').owner).toBe('Main wallet');
    expect(ownedAddressFor(ours, 1, {}, 'preprod').owner).toBe('Subwallet 1');
    expect(ownedAddressFor(ours, 10, {}, 'preprod').owner).toBe('Subwallet 10');
  });

  it('a personal name never travels without its slot', () => {
    const names = { '1': 'Savings', '2': 'Savings', '0': 'Everything' };
    expect(ownedAddressFor(ours, 1, names, 'preprod').owner).toBe('Savings (subwallet 1)');
    expect(ownedAddressFor(ours, 2, names, 'preprod').owner).toBe('Savings (subwallet 2)');
    expect(ownedAddressFor(ours, 0, names, 'preprod').owner).toBe('Everything (main wallet)');
  });

  it('two wallets wearing one name still produce two distinguishable owners and two addresses', () => {
    const names = { '1': 'Savings', '2': 'Savings' };
    const a = ownedAddressFor(ours, 1, names, 'preprod');
    const b = ownedAddressFor(ours, 2, names, 'preprod');
    expect(a.owner).not.toBe(b.owner);
    expect(a.address.bech32).not.toBe(b.address.bech32);
  });

  it('a pathological name cannot impersonate a slot: the real slot rides along', () => {
    expect(ownedAddressFor(ours, 2, { '2': 'Subwallet 1' }, 'preprod').owner).toBe('Subwallet 1 (subwallet 2)');
  });

  it('refuses a slot the picker does not offer', () => {
    expect(() => ownedAddressFor(ours, 11, {}, 'preprod')).toThrow(/not a wallet/);
    expect(() => ownedAddressFor(ours, -1, {}, 'preprod')).toThrow(/not a wallet/);
  });

  it('cannot be forged apart from its constructor', () => {
    // @ts-expect-error the brand is module-private: no literal can be an OwnedAddress
    const forged: OwnedAddress = {
      address: ownedAddressFor(ours, 0, {}, 'preprod').address,
      account: 1,
      name: 'x',
      slot: 'subwallet 1',
      owner: 'x'
    };
    expect(forged.account).toBe(1);
  });
});
