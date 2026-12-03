// @vitest-environment jsdom
/* The screen harness puts node's byte types where a jsdom test shares them with the wallet's code, before any code runs (its first lines). */
import './company-harness.test-support.js';

import { NETWORK } from 'midnight-identity/network';
import { describe, expect, it } from 'vitest';

import { addressFor } from '../../../../packages/identity/src/wallet/address.js';

/* The address `addressFor` makes in node's own realm from thirty-two bytes of 7 on the page's network, printed once in a plain node process. */
const MADE_IN_NODE =
  'mn_shield-addr_preprod1r8f3dw9ujvdflvcgxuxvg0rt7lldneyy5kn7jc0vfd50m9fyucp0644ju70w6ppxmwuh8ec5nutzxmd64e0tq4v43st47p07m3c5tyqlxgv3y';

describe("A PRIVATE ADDRESS IS MADE IN A BROWSER-LIKE TEST, AS IT IS IN A NODE ONE (THE SCREEN HARNESS PUTS NODE'S BYTE TYPES IN PLACE)", () => {
  it('an address made from a seed here is the string node makes from the same seed', () => {
    /* RED WHEN: the bytes a test builds and the bytes the address code builds are of two byte types, so no address is made. */
    // @ts-expect-error: bytes this realm builds where only a derived money key goes, the very bytes this test is about
    const made = addressFor(new Uint8Array(32).fill(7), NETWORK).bech32;
    /* RED WHEN: this realm makes another address, well formed or not, from the same seed as node's. */
    expect(made).toBe(MADE_IN_NODE);
    const sevens = Uint8Array.from({ length: 32 }, () => 7);
    // @ts-expect-error: bytes this realm builds where only a derived money key goes, the very bytes this test is about
    const again = addressFor(sevens, NETWORK).bech32;
    expect(again).toBe(MADE_IN_NODE);
  });
});
