import type { RoundOnChain } from 'vaults-core/midnight/account-calls-read.js';
import { describe, expect, it } from 'vitest';

import { shownOnTheChain } from './governed-call-on-device.js';

const ID = 'ab'.repeat(32);
const round = (held: RoundOnChain['held'], over: Partial<RoundOnChain> = {}): RoundOnChain => ({
  held,
  approvals: 0,
  ...over
});
const shows = (circuit: string, now: RoundOnChain | undefined): Promise<boolean> =>
  shownOnTheChain(
    { roundsOnChain: async (ids) => (now === undefined ? {} : Object.fromEntries(ids.map((id) => [id, now]))) },
    ID.toUpperCase(),
    circuit
  )();

describe('WHETHER THE CHAIN ALREADY SHOWS WHAT A CALL DOES TO ITS PROPOSAL', () => {
  it.each([
    ['propose', round('open'), true],
    ['propose', round('never'), false],
    ['approve', round('open', { approvedHere: true }), true],
    ['approve', round('open', { approvals: 2, approvedHere: false }), false],
    ['approve', round('closed'), true],
    ['cancel', round('open', { approvedHere: true }), false],
    ['cancel', round('closed'), true],
    ['setThreshold', round('open'), false],
    ['setThreshold', undefined, false]
  ] as const)('%s, where the chain shows the proposal as %o: %s', async (circuit, now, shown) => {
    /* RED WHEN: a call that did not land is taken as landed, so a person's approval or change is never sent. */
    expect(await shows(circuit, now)).toBe(shown);
  });

  it('a device that reads no proposals shows nothing', async () => {
    expect(await shownOnTheChain(undefined, ID, 'propose')()).toBe(false);
  });
});
