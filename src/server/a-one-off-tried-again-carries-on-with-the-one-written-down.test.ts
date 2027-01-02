import type { SealedProposal } from 'vaults-core/core/types.js';
import { NotHandedOver } from 'vaults-web-shared/hand-over.js';
import { type OneOffRaiseDoors, raiseOneOffHere } from 'vaults-web-shared/one-off-raised-here.js';
import { type OneOffRaisedHere } from 'vaults-web-shared/one-off-under-way.js';
import { inFlightInMemory } from 'vaults-web-shared/vault-operation.test-support.js';
import { describe, expect, it } from 'vitest';

import { CO, fileDatabaseOwner } from './a-company-of-two-seats.test-support.js';
import { afresh, asked, DAY_MS, hidingSince, lands, NOW, written } from './a-one-off-tried-again.test-support.js';

/**
 * A one-off payment tried again carries on with the one this seat already wrote down, whatever became of its first
 * send: read from the company's records and the chain alone, as a page opened afresh reads them.
 */

/** Leaves the proposal filed without its entry, as it would be if the service kept one and lost the other. */
const itsEntryLost = async (id: string): Promise<void> => {
  await fileDatabaseOwner()`DELETE FROM manifest_entries WHERE company = ${CO} AND record_key = ${`proposal:proposal:${id}`}`;
};

describe('A ONE-OFF TRIED AGAIN IS THE ONE ALREADY WRITTEN DOWN, NEVER A SECOND', () => {
  it('the answer to the first send lost and the page opened again: the chain holds the first, and nothing more is written down or sent', async () => {
    const before = await written();
    const first = afresh(async (tx, call) => {
      await lands?.(tx, call);
      throw new Error('the answer was lost');
    });
    await expect(raiseOneOffHere(first.doors, asked('answer lost'))).rejects.toThrow(/answer was lost/u);
    const again = afresh(lands);
    /* A window made afresh, a little later, as the page opened again asks for it. */
    const round = await raiseOneOffHere(
      again.doors,
      asked('answer lost', { opensAt: NOW, closesAt: NOW + 5n * 86_400n })
    );
    /* RED WHEN: a raise that landed unseen is raised again beside itself, so its signers may approve and pay it twice. */
    expect(await written()).toHaveLength(before.length + 1);
    expect(again.sent).toEqual([]);
    expect(round).toMatchObject({ carriedOn: true, status: 'open' });
    expect(before).not.toContain(round.id);
  }, 170_000);

  it('every payer refused and nothing was sent: the second try sends the raise of the one written down', async () => {
    const before = await written();
    const refused = afresh(async () => {
      throw new NotHandedOver('nobody paid the fee. Nothing was sent.');
    });
    await expect(raiseOneOffHere(refused.doors, asked('refused'))).rejects.toThrow(/nobody paid/u);
    const [kept] = (await written()).filter((id) => !before.includes(id));
    /* RED WHEN: the raise is sent before its proposal is written down, so nothing says it may stand. */
    expect(kept).toBeDefined();
    const again = afresh(lands);
    const round = await raiseOneOffHere(again.doors, asked('refused'));
    /* RED WHEN: the second try writes down another proposal while the first may still be sent, so two may stand. */
    expect(round).toMatchObject({ id: kept, carriedOn: true });
    expect(again.sent).toEqual(['propose']);
    expect(await written()).toHaveLength(before.length + 1);
  }, 170_000);

  it("one that can no longer reach the chain, by the chain's own time, is passed over; while that time is not read, nothing is raised", async () => {
    const refused = afresh(async () => {
      throw new NotHandedOver('nobody paid the fee. Nothing was sent.');
    });
    await expect(raiseOneOffHere(refused.doors, asked('past its time'))).rejects.toThrow(/nobody paid/u);
    const before = await written();
    const unread = afresh(lands, {
      chainTime: async () => {
        throw new Error('the indexer did not answer');
      }
    });
    /* RED WHEN: a time that could not be read is taken as the first being over, and a second is raised beside it. */
    await expect(raiseOneOffHere(unread.doors, asked('past its time'))).rejects.toThrow(/time could not be read/u);
    expect(await written()).toEqual(before);
    const later = afresh(lands, { chainTime: async () => Date.now() + 2 * DAY_MS });
    const round = await raiseOneOffHere(later.doors, asked('past its time'));
    /* RED WHEN: a payment whose raise can never land any more stops the person from ever raising it. */
    expect(round.carriedOn).toBeUndefined();
    expect(before).not.toContain(round.id);
  }, 170_000);

  it('another reason is another payment, and so is the same one once its window has ended', async () => {
    const first = await raiseOneOffHere(afresh(lands).doors, asked('March'));
    const other = await raiseOneOffHere(afresh(lands).doors, asked('April'));
    /* RED WHEN: a second payment the person means is taken for the first. */
    expect(other.id).not.toBe(first.id);
    const ended = afresh(lands, { chainTime: async () => Date.now() + 7 * DAY_MS });
    const next = await raiseOneOffHere(ended.doors, asked('March'));
    /* RED WHEN: a payment whose window has ended, which the chain pays no more, holds the next one back. */
    expect(next.id).not.toBe(first.id);
  }, 170_000);

  it('a list the service serves without the first is refused, and so is one that calls it withdrawn', async () => {
    const before = await written();
    const first = afresh(lands);
    const { id } = await raiseOneOffHere(first.doors, asked('withheld'));
    const serving = (change: (p: SealedProposal) => SealedProposal | null, over: Partial<OneOffRaiseDoors> = {}) => {
      const { doors, sent } = afresh(lands, over);
      const proposals = async () =>
        (await doors.records.proposals!()).flatMap((p) => {
          const now = p.id === id ? change(p) : p;
          return now === null ? [] : [now];
        });
      return { doors: { ...doors, records: { ...doors.records, proposals } }, sent };
    };
    /* Another browser of the same person's: nothing kept in it says the first was raised. */
    const elsewhere = () => ({ raised: inFlightInMemory<OneOffRaisedHere>() });
    const hidden = serving(() => null, elsewhere());
    /* RED WHEN: the service's own list is believed to be whole, and the same payment is raised and paid a second time. */
    await expect(raiseOneOffHere(hidden.doors, asked('withheld'))).rejects.toThrow(/cannot tell whether you already/u);
    const called = serving((p) => ({ ...p, status: 'cancelled' }), elsewhere());
    /* RED WHEN: the status the service serves decides whether a payment stands. */
    expect(await raiseOneOffHere(called.doors, asked('withheld'))).toMatchObject({ id, carriedOn: true });
    expect([...hidden.sent, ...called.sent]).toEqual([]);
    expect(await written()).toHaveLength(before.length + 1);
  }, 170_000);

  it('one whose raise landed before its record was anchored is not raised again when the service hides it', async () => {
    const before = await written();
    /* Its own amount: its record is never entered, so no other payment here may have to open it. */
    const payment = asked('hidden', { amount: 1_201n });
    const { doors } = afresh(async (tx, call) => {
      await lands?.(tx, call);
      throw new Error('the window was closed');
    });
    await expect(raiseOneOffHere(doors, payment)).rejects.toThrow(/closed/u);
    const [id] = (await written()).filter((x) => !before.includes(x));
    await itsEntryLost(id!);
    const again = afresh(lands);
    const proposals = async () => (await again.doors.records.proposals!()).filter((p) => p.id !== id);
    const e: unknown = await raiseOneOffHere(
      { ...again.doors, records: { ...again.doors.records, proposals } },
      payment
    ).catch((x: unknown) => x);
    /* RED WHEN: only the company's records say a payment was raised, and none names one that was never anchored. */
    expect(String(e)).toContain(`this browser raised it as ${id}`);
    expect(again.sent).toEqual([]);
    expect(await written()).toHaveLength(before.length + 1);
  }, 170_000);

  it('two windows raising the same payment at once write one down', async () => {
    const before = await written();
    const other = afresh(lands);
    const held = afresh(lands);
    const raised = {
      ...held.doors.raised,
      claim: async (...of: Parameters<typeof held.doors.raised.claim>) => {
        await raiseOneOffHere(other.doors, asked('two windows'));
        return held.doors.raised.claim(...of);
      }
    };
    /* RED WHEN: a payment is filed and sent before anything on this device says it is being raised. */
    await expect(raiseOneOffHere({ ...held.doors, raised }, asked('two windows'))).rejects.toThrow(/another window/u);
    expect(held.sent).toEqual([]);
    expect(await written()).toHaveLength(before.length + 1);
  }, 170_000);

  /** A window whose person goes away: what it keeps stays kept, and `cut` says what it was about to do. */
  const goneAway = (doors: OneOffRaiseDoors, cut: (doors: OneOffRaiseDoors) => Partial<OneOffRaiseDoors>) => {
    const stays = { ...doors, raised: { ...doors.raised, forget: async () => undefined } };
    return { ...stays, ...cut(stays) };
  };
  it('a window cut off before it filed anything does not hold the payment back', async () => {
    const before = await written();
    const first = afresh(lands);
    const cut = goneAway(first.doors, (d) => ({
      oneOffFiling: {
        ...d.oneOffFiling,
        put: async () => {
          throw new Error('the window was closed');
        }
      }
    }));
    await expect(raiseOneOffHere(cut, asked('cut before filing', { amount: 1_301n }))).rejects.toThrow(/closed/u);
    const again = afresh(lands);
    /* RED WHEN: a payment that never left this device is refused for its whole window. */
    const round = await raiseOneOffHere(again.doors, asked('cut before filing', { amount: 1_301n }));
    expect(round.status).toBe('open');
    expect([...first.sent, ...again.sent]).toEqual(['propose']);
    expect(await written()).toHaveLength(before.length + 1);
  }, 170_000);

  it('a window cut off once its proposal is written down and before anything may leave: carried on when served, made again when hidden', async () => {
    for (const hidden of [false, true]) {
      const before = await written();
      const payment = asked(`cut after filing ${String(hidden)}`, { amount: hidden ? 1_303n : 1_302n });
      const first = afresh(lands);
      const cut = goneAway(first.doors, (d) => ({
        raised: {
          ...d.raised,
          reclaim: async () => {
            throw new Error('the window was closed');
          }
        }
      }));
      await expect(raiseOneOffHere(cut, payment)).rejects.toThrow(/closed/u);
      const [id] = (await written()).filter((x) => !before.includes(x));
      /* Only the payment's own record stays entered. */
      await itsEntryLost(id!);
      const again = afresh(lands);
      const round = await raiseOneOffHere(hidden ? hidingSince(again.doors, before) : again.doors, payment);
      /* RED WHEN: a proposal written down and never sent holds the payment back, or is passed over for a second one while it is served. */
      expect(round.id === id, String(hidden)).toBe(!hidden);
      /* RED WHEN: more than one raise of the payment leaves. */
      expect([...first.sent, ...again.sent], String(hidden)).toEqual(['propose']);
    }
  }, 170_000);

  it('of two windows where the second takes the payment over, exactly one raise leaves, whatever the service hides', async () => {
    for (const hidden of [false, true]) {
      const before = await written();
      const payment = asked(`taken over ${String(hidden)}`, { amount: hidden ? 1_305n : 1_304n });
      const first = afresh(lands);
      const second = afresh(lands);
      const { service } = first.doors;
      const slow: OneOffRaiseDoors = {
        ...first.doors,
        service: {
          ...service,
          file: async (...of) => {
            const answer = await service.file!(...of);
            /* A service that hides the proposal hides that it was entered too. */
            if (hidden) await itsEntryLost(of[1].proposal.id);
            await raiseOneOffHere(hidden ? hidingSince(second.doors, before) : second.doors, payment);
            return answer;
          }
        }
      };
      /* RED WHEN: the first window sends its raise after another took the payment over, so two may be approved and paid. */
      await expect(raiseOneOffHere(slow, payment)).rejects.toMatchObject({
        nothingWasSent: true,
        message: expect.stringMatching(/took this payment over/u)
      });
      expect([first.sent, second.sent], String(hidden)).toEqual([[], ['propose']]);
    }
  }, 170_000);

  it('one too old to be paid any more is passed over without being opened', async () => {
    await raiseOneOffHere(afresh(lands).doors, asked('old and unreadable'));
    const later = afresh(lands, { chainTime: async () => Date.now() + 9 * DAY_MS });
    const opened: string[] = [];
    const blind: OneOffRaiseDoors = {
      ...later.doors,
      records: {
        ...later.doors.records,
        oneOffs: {
          ...later.doors.records.oneOffs,
          kept: new Map(),
          at: async (...of) => {
            opened.push(of[1]);
            return later.doors.records.oneOffs.at(...of);
          }
        }
      }
    };
    /* RED WHEN: every payment this seat ever raised is opened again before a new one, and one bad old record stops them all. */
    expect((await raiseOneOffHere(blind, asked('a new one'))).carriedOn).toBeUndefined();
    /* Asked once, for its own new number, before it is filed. */
    expect(opened).toHaveLength(1);
  }, 170_000);

  it('a proposal of this seat that stands and cannot be read stops the raise, naming it', async () => {
    const first = await raiseOneOffHere(afresh(lands).doors, asked('unreadable'));
    const { doors, sent } = afresh(lands);
    const blind: OneOffRaiseDoors = {
      ...doors,
      records: {
        ...doors.records,
        oneOffs: {
          ...doors.records.oneOffs,
          kept: new Map(),
          at: async () => {
            throw new Error('the service gave no answer');
          }
        }
      }
    };
    const before = await written();
    const e: unknown = await raiseOneOffHere(blind, asked('unreadable')).catch((x: unknown) => x);
    /* RED WHEN: a payment that could not be read is taken as another one, and a second is raised beside it. */
    expect(String(e)).toMatch(/cannot tell whether you already raised this payment/u);
    expect(String(e)).toMatch(/still stands and could not be read here/u);
    expect(await written()).toEqual(before);
    expect(before).toContain(first.id);
    expect(sent).toEqual([]);
  }, 170_000);
});
