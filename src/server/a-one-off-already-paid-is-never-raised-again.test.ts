import { raiseOneOffHere } from 'vaults-web-shared/one-off-raised-here.js';
import { OneOffPaidAlready } from 'vaults-web-shared/one-off-under-way.js';
import { describe, expect, it } from 'vitest';

import {
  afresh,
  asked,
  closedOnChain,
  DAY_MS,
  elsewhere,
  hidingSince,
  lands,
  written
} from './a-one-off-tried-again.test-support.js';

/** A one-off payment the chain shows paid is never raised a second time in its window, whatever finds or hides it. */

describe('A ONE-OFF ALREADY PAID, PRESSED AGAIN', () => {
  it('one already paid is never raised again in its window: found by this browser alone, or by the records alone', async () => {
    for (const [i, by] of (['recordPaymentFromVault', 'recordBatchFromVault'] as const).entries()) {
      const before = await written();
      const payment = asked(`paid by ${by}`, { amount: 1_401n + BigInt(i) });
      const paid = await raiseOneOffHere(afresh(lands).doors, payment);
      const after = await written();
      for (const [from, over, hidden] of [
        ['this browser and the records', {}, false],
        ['this browser alone', {}, true],
        ['the records alone', elsewhere(), false]
      ] as const) {
        const again = afresh(lands, over);
        const doors = closedOnChain(again.doors, paid.chainId, [by]);
        const e: unknown = await raiseOneOffHere(hidden ? hidingSince(doors, before) : doors, payment).catch(
          (x: unknown) => x
        );
        /* RED WHEN: a payment the chain shows paid is taken as never made, so it is raised, approved and paid twice. */
        expect(e, from).toBeInstanceOf(OneOffPaidAlready);
        expect(String(e), from).toMatch(
          /already made this payment, as .+ was paid\..+ give it another reason\. Nothing was written down or sent/u
        );
        expect(again.sent, from).toEqual([]);
        expect(await written(), from).toEqual(after);
      }
      /* The records hide it and this browser never raised it: the list is refused, never believed whole. */
      const blind = afresh(lands, elsewhere());
      const hiding = hidingSince(closedOnChain(blind.doors, paid.chainId, [by]), before);
      await expect(raiseOneOffHere(hiding, payment)).rejects.toThrow(/cannot tell whether you already/u);
      expect(blind.sent).toEqual([]);
    }
  }, 170_000);

  it('another reason, and the same payment once its window ended, may follow one that was paid', async () => {
    const payment = asked('paid in March', { amount: 1_403n });
    const paid = await raiseOneOffHere(afresh(lands).doors, payment);
    const by = ['recordPaymentFromVault'];
    const other = await raiseOneOffHere(closedOnChain(afresh(lands).doors, paid.chainId, by), {
      ...payment,
      reason: 'paid in April'
    });
    /* RED WHEN: a payment made stops one the person means to make for another reason. */
    expect(other.carriedOn).toBeUndefined();
    for (const over of [{}, elsewhere()]) {
      const later = afresh(lands, { ...over, chainTime: async () => Date.now() + 7 * DAY_MS });
      const next = await raiseOneOffHere(closedOnChain(later.doors, paid.chainId, by), payment);
      /* RED WHEN: a paid payment stops the same one for ever. */
      expect(next.id).not.toBe(paid.id);
    }
  }, 170_000);

  it('one withdrawn, or cleared because nothing could carry it out, is over and may be raised again', async () => {
    for (const [i, by] of (['cancel', 'closeDeadProposal'] as const).entries())
      for (const [j, over] of [{}, elsewhere()].entries()) {
        const payment = asked(`closed by ${by}`, { amount: 1_410n + BigInt(2 * i + j) });
        const first = await raiseOneOffHere(afresh(lands).doors, payment);
        const again = afresh(lands, over);
        const round = await raiseOneOffHere(closedOnChain(again.doors, first.chainId, [by]), payment);
        /* RED WHEN: a payment withdrawn is said to have been paid, and nobody can make it any more. */
        expect(round.carriedOn).toBeUndefined();
        expect(round.id).not.toBe(first.id);
        expect(again.sent).toEqual(['propose']);
      }
  }, 170_000);

  it('one closed by a call not known, by several that may have paid it, or by none that was read stops the raise', async () => {
    const payment = asked('closed unsaid', { amount: 1_420n });
    const first = await raiseOneOffHere(afresh(lands).doors, payment);
    for (const by of [['aCircuitOfALaterBuild'], ['cancel', 'recordPaymentFromVault'], [], undefined])
      for (const over of [{}, elsewhere()]) {
        const again = afresh(lands, over);
        const e: unknown = await raiseOneOffHere(closedOnChain(again.doors, first.chainId, by), payment).catch(
          (x: unknown) => x
        );
        /* RED WHEN: a close that may have been the payment is taken as a withdrawal, and it is raised again. */
        expect(String(e), String(by)).toMatch(/cannot tell whether .+ does not say whether it was paid/u);
        /* RED WHEN: a close that is final is answered with a press that can never change it. */
        expect(String(e)).toMatch(/give it another reason/u);
        expect(String(e)).not.toMatch(/Press Pay/u);
        expect(again.sent).toEqual([]);
      }
  }, 170_000);
});
