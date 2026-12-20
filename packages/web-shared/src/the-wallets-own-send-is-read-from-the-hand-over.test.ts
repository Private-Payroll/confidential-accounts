/** The way a call goes from the person's own wallet, read from a hand-over by every action that must send it so. */
import { describe, expect, it } from 'vitest';

import { ownSendOf } from './hand-over.js';

const ownSend = async (): Promise<void> => undefined;
const servicesWay = async (): Promise<void> => undefined;
const fallback = { toChain: ownSend, fellBack: () => undefined, taken: () => false };

describe("THE WALLET'S OWN SEND, READ FROM A HAND-OVER", () => {
  it("is the way straight to the chain on our service's path, never the way the service is handed the call", () => {
    /* RED WHEN: on our service's path the call is given to the service's way rather than the wallet's own. */
    expect(ownSendOf({ path: 'service', toChain: servicesWay, fallback })).toBe(ownSend);
  });

  it("is the hand-over's own way on every other path, and none where it names none", () => {
    expect(ownSendOf({ path: 'chain', toChain: ownSend })).toBe(ownSend);
    expect(ownSendOf({ path: 'company-service', toChain: ownSend })).toBe(ownSend);
    /* RED WHEN: a way to send is made up where the hand-over names none. */
    expect(ownSendOf({ path: 'service' })).toBeUndefined();
    expect(ownSendOf({ path: 'chain' })).toBeUndefined();
    expect(ownSendOf(undefined)).toBeUndefined();
  });
});
