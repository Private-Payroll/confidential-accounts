// A claim on a send is held by one request at a time, lapses past its bound, and is released only by its holder.
import type { SealedAccount } from 'vaults-core/core/types.js';
import { describe, expect, it } from 'vitest';

import { freshStore } from '../../testing/fresh-store.js';
import { aCompanyMade } from '../../testing/scopes-through-their-checks.js';

const account: SealedAccount = {
  id: 'c1',
  createdAt: '2026-11-01T00:00:00.000Z',
  keyEpoch: 0,
  signerCount: 1,
  memberUserIds: ['usr_a'],
  pendingSigners: [],
  wrappedKeys: [],
  inboxPublicKey: 'aa',
  sealedPolicy: { iv: '00', tag: '11', body: '22' },
  companyLabel: null
};
const HOUR = 3_600_000;

const claimsOf = async () => {
  const store = await freshStore();
  const at = store.at(await aCompanyMade(store, account));
  return {
    take: (key: string, bound: number) => at.write((ops) => ops.takeClaim(key, bound)),
    held: (key: string, bound: number) => at.read((reads) => reads.claimHeld(key, bound)),
    renew: at.renewClaim.bind(at),
    release: at.releaseClaim.bind(at)
  };
};

describe("a company's claims", () => {
  it('ONE REQUEST HOLDS A CLAIM UNTIL IT RELEASES IT; ANOTHER KEY IS FREE', async () => {
    const claims = await claimsOf();
    const first = await claims.take('send prp_1', HOUR);
    // RED WHEN a held claim is taken again, so two requests send one thing at once.
    expect([first === null, await claims.take('send prp_1', HOUR)]).toEqual([false, null]);
    expect(await claims.take('send prp_2', HOUR)).not.toBeNull();
    await claims.release('send prp_1', first ?? 0);
    expect(await claims.take('send prp_1', HOUR)).not.toBeNull();
  });

  it('A CLAIM PAST ITS BOUND IS TAKEN BY THE NEXT REQUEST, AND THE LATE HOLDER RELEASES NOTHING OF IT', async () => {
    const claims = await claimsOf();
    const late = await claims.take('creation', HOUR);
    await new Promise((r) => setTimeout(r, 20));
    // RED WHEN a claim never lapses, so a request that died holding it stops every later send.
    const next = await claims.take('creation', 10);
    expect(next).not.toBeNull();
    await claims.release('creation', late ?? 0);
    // RED WHEN the late holder's release frees the claim another request now holds.
    expect(await claims.take('creation', HOUR)).toBeNull();
  });

  it('A CLAIM READS AS HELD UNTIL IT IS RELEASED OR LAPSES', async () => {
    const claims = await claimsOf();
    const held = (bound: number) => claims.held('send prp_1', bound);
    const at = await claims.take('send prp_1', HOUR);
    await new Promise((r) => setTimeout(r, 20));
    // RED WHEN a lapsed claim, or none, reads as held, or a held one as free.
    expect([await held(HOUR), await held(10)]).toEqual([true, false]);
    await claims.release('send prp_1', at ?? 0);
    expect(await held(HOUR)).toBe(false);
  });

  it('A CLAIM RENEWED LAPSES ITS BOUND AFTER THE RENEWAL, AND ONE TAKEN SINCE BY ANOTHER IS NOT RENEWED', async () => {
    const claims = await claimsOf();
    const held = (bound: number) => claims.held('send prp_1', bound);
    const at = (await claims.take('send prp_1', HOUR)) ?? 0;
    await new Promise((r) => setTimeout(r, 60));
    expect(await claims.renew('send prp_1', at)).toBe(true);
    // RED WHEN a renewed claim still lapses its bound after it was taken.
    expect(await held(50)).toBe(true);
    await new Promise((r) => setTimeout(r, 60));
    expect(await claims.take('send prp_1', 50)).not.toBeNull();
    // RED WHEN a holder whose claim lapsed renews it over the request that took it since.
    expect(await claims.renew('send prp_1', at)).toBe(false);
  });

  it('TWO REQUESTS CLAIMING ONE KEY AT ONCE: ONE CLAIMS', async () => {
    const claims = await claimsOf();
    const both = await Promise.all([claims.take('send prp_1', HOUR), claims.take('send prp_1', HOUR)]);
    expect(both.filter((p) => p !== null)).toHaveLength(1);
  });
});
