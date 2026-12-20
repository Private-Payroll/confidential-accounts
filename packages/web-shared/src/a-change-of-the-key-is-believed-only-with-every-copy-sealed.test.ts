/** A change of the company's key is believed only when each seat's copy is its key sealed to that seat, and owed a repair while a seat has none. */
import { describe, expect, it } from 'vitest';

import { newNonceSecret } from '../../../src/midnight/company-nonce-secret.js';
import { ADA, aRotation, aWorld, BO, CY, DEE, deviceOn, newestRotation } from './company-key-here.test-support.js';

describe("A CHANGE OF THE COMPANY'S KEY IS BELIEVED ONLY WITH EVERY SEAT'S COPY SEALED TO THAT SEAT", () => {
  it('a change whose copy for one seat is another key is not believed by a seat that holds its key, and nothing new is sealed', async () => {
    const w = aWorld([ADA, BO, CY, DEE]);
    w.retire(CY);
    await deviceOn(w, ADA).rotate();
    const k1 = await deviceOn(w, BO).key();
    w.retire(DEE);
    await aRotation(w, BO, {
      key: newNonceSecret(),
      previous: k1.payKey!,
      copyOf: { seat: ADA.seat, key: newNonceSecret() }
    });
    const bo = await deviceOn(w, BO).key();
    /* RED WHEN: a change is believed though a seat's copy in it is not the seal of its key, so that seat never holds it. */
    expect([bo.epoch, bo.newest]).toEqual([1, 2]);
    expect(() => bo.sealing()).toThrow(/is not that key sealed to that seat/u);
  });

  it('a seat seated after the newest change, with its sealing key on the chain, is owed a repair that gives it a copy', async () => {
    const w = aWorld([ADA, BO, CY]);
    w.retire(CY);
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 1 });
    w.seat(DEE);
    /* RED WHEN: a seat the chain holds with no copy in the newest change, which the chain has not taken up, owes nothing. */
    expect(await deviceOn(w, ADA).rotate()).toMatchObject({ state: 'rotated', epoch: 2 });
    expect(w.dir.rotations?.at(-1)).toMatchObject({ repairs: 1 });
    expect(newestRotation(w).wraps.map((x) => x.seat)).toContain(DEE.seat);
    expect(await deviceOn(w, ADA).rotate()).toEqual({ state: 'not-needed' });
  });
});
