import { addressFor, identityFromSecret, newSecret } from 'midnight-identity';
import type { Identity } from 'midnight-identity/keys/derivation';
import { NETWORK } from 'midnight-identity/network';
import { describe, expect, it } from 'vitest';

import type { NetworkName } from '../../../../src/midnight/network.js';
import { holdsTheCoinKeyOf } from './own-coin-key.js';

const network = NETWORK as NetworkName;
const ours = identityFromSecret(newSecret());
const addressOf = (identity: Identity): string => addressFor(identity.moneyAt(0).zswap, network).bech32;

describe("whether an address typed carries one of this wallet's own coin keys", () => {
  it("knows its own address, and not another wallet's or one that does not read as an address", () => {
    expect(holdsTheCoinKeyOf(ours, network, addressOf(ours))).toBe(true);
    expect(holdsTheCoinKeyOf(ours, network, addressOf(identityFromSecret(newSecret())))).toBe(false);
    expect(holdsTheCoinKeyOf(ours, network, 'not an address')).toBe(false);
  });

  it('throws when its own addresses cannot be worked out, and never answers that the address is not its own', () => {
    const unworkable = new Proxy(ours, {
      get: (target, key) =>
        key === 'moneyAt'
          ? () => {
              throw new Error('the subwallet keys did not derive');
            }
          : Reflect.get(target, key)
    });
    /* RED WHEN: a failure to work out this wallet's own address is swallowed, so its own address passes as another's. */
    expect(() => holdsTheCoinKeyOf(unworkable, network, addressOf(ours))).toThrow('the subwallet keys did not derive');
  });
});
