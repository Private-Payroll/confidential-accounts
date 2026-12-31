/** The fee payer's wallet: when it is built again, from what, and when the wallet built takes over. */
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AGAIN_SOON_MS, DUST_READ_AGAIN_EVERY_MS, feePayerHeld, type HeldParts, STUCK_MS } from './fee-payer-held.js';

/** A running wallet the test can fail: its whole state and its DUST part each a subject, and a spend it finds late. */
function parts(name: string) {
  const whole = new Subject<unknown>();
  const dust = new Subject<unknown>();
  const late = new AbortController();
  /** What the chain says of a coin asked for, and every coin asked. */
  const chain: { spent: boolean | Error; asked: bigint[] } = { spent: true, asked: [] };
  const stopped: string[] = [];
  const held: HeldParts & { name: string } = {
    name,
    payerDust: {
      foundLate: late.signal,
      lastFeeEnds: null,
      noFeeBefore: null,
      chainShowsSpent: async (coin) => {
        chain.asked.push(coin);
        if (chain.spent instanceof Error) throw chain.spent;
        return chain.spent;
      }
    },
    provider: { name },
    facade: { state: () => whole, dust: { state: dust } },
    dust: () => 1n,
    night: () => 1n,
    stop: () => {
      stopped.push(name);
    }
  };
  return { held, whole, dust, late, chain, stopped };
}

const settled = () =>
  new Promise((r) => {
    setTimeout(r, 0);
  });

function holderOver(first: ReturnType<typeof parts>, next: (ReturnType<typeof parts> | Error)[], clock = { t: 0 }) {
  const rebuilds: boolean[] = [];
  const saved: string[] = [];
  const notes: string[] = [];
  const given: number[] = [];
  const holder = feePayerHeld(first.held, {
    feeGiven: (until) => {
      given.push(until);
    },
    rebuild: async (fromTheChain) => {
      rebuilds.push(fromTheChain);
      const n = next.shift();
      if (n === undefined || n instanceof Error) throw n ?? new Error('nothing to build');
      return n.held;
    },
    save: async (p) => {
      saved.push((p as { name?: string }).name ?? '?');
    },
    note: (l) => {
      notes.push(l);
    },
    now: () => clock.t
  });
  return { holder, rebuilds, saved, notes, given };
}

describe("the fee payer's wallet is held in one place and built again when it fails", () => {
  /* RED WHEN: a failure of the DUST part is not watched, so nothing builds the wallet again. */
  it('a failure of the DUST part starts one rebuild, and a second failure while it builds starts none', async () => {
    const a = parts('a');
    const b = parts('b');
    const { rebuilds, notes } = holderOver(a, [b]);
    a.dust.error(new Error('Wallet.Sync: unknown block hash'));
    a.whole.error(new Error('[object ErrorEvent]'));
    await settled();
    expect(rebuilds).toEqual([false]);
    expect(notes[0]).toContain('its DUST part failed (Wallet.Sync: unknown block hash)');
  });

  /* RED WHEN: the rebuilt wallet takes over the moment it is built, in the middle of a payment. */
  it('the rebuilt wallet is used only once it is handed over, the old one is stopped and the new one saved', async () => {
    const a = parts('a');
    const b = parts('b');
    const { holder, saved } = holderOver(a, [b]);
    a.whole.error(new Error('[object ErrorEvent]'));
    await settled();
    expect(holder.current()).toBe(a.held);
    holder.settle();
    await settled();
    expect(holder.current()).toBe(b.held);
    expect(a.stopped).toEqual(['a']);
    expect(saved).toEqual(['b']);
  });

  /* RED WHEN: a saved state that failed once is restored again straight after, and fails the same way. */
  it('a failure soon after a rebuild reads the chain itself; one much later reads the saved state again', async () => {
    const clock = { t: 0 };
    const a = parts('a');
    const b = parts('b');
    const c = parts('c');
    const d = parts('d');
    const { holder, rebuilds } = holderOver(a, [b, c, d], clock);
    holder.recover('first');
    await settled();
    holder.settle();
    clock.t += AGAIN_SOON_MS - 1;
    holder.recover('soon after');
    await settled();
    holder.settle();
    clock.t += AGAIN_SOON_MS;
    holder.recover('much later');
    await settled();
    expect(rebuilds).toEqual([false, true, false]);
  });

  /* RED WHEN: a rebuild that fails replaces the wallet with nothing, or stops the next failure from trying again. */
  it('a rebuild that fails leaves the wallet in place, and the next failure tries again', async () => {
    const a = parts('a');
    const b = parts('b');
    const { holder, rebuilds, notes } = holderOver(a, [new Error('the indexer is away'), b]);
    holder.recover('first');
    await settled();
    holder.settle();
    expect(holder.current()).toBe(a.held);
    holder.recover('again');
    await settled();
    holder.settle();
    expect(holder.current()).toBe(b.held);
    expect(rebuilds).toHaveLength(2);
    expect(notes.join('\n')).toContain('failed (the indexer is away)');
  });

  /* RED WHEN: a save during a rebuild writes the failing wallet's state where the rebuild is about to read it. */
  it('nothing is saved while a rebuild is under way or waiting to be handed over', async () => {
    const a = parts('a');
    const b = parts('b');
    const { holder, saved } = holderOver(a, [b]);
    holder.recover('stuck');
    await holder.save();
    await settled();
    await holder.save();
    expect(saved).toEqual([]);
    holder.settle();
    await holder.save();
    expect(saved).toEqual(['b', 'b']);
  });

  /*
   * RED WHEN: a height left below the chain's is never noticed, because the wallet's own streams never report it.
   * RED WHEN: a height that is still moving, or one at the chain's, is taken as stuck.
   */
  it("a DUST height left below the chain's for long enough starts a rebuild; a moving or current one does not", async () => {
    vi.useFakeTimers();
    try {
      const clock = { t: 0 };
      const a = parts('a');
      const { holder, rebuilds } = holderOver(a, [parts('b')], clock);
      let reading = { applied: 10n as bigint | null, tip: 20n };
      const stop = holder.watchHeight(async () => reading, 1_000);
      const tick = async (ms: number) => {
        for (let left = ms; left > 0; left -= 1_000) {
          clock.t += 1_000;
          await vi.advanceTimersByTimeAsync(1_000);
        }
      };
      await tick(1_000);
      for (let i = 0; i < 5; i += 1) {
        reading = { applied: 11n + BigInt(i), tip: 20n };
        await tick(STUCK_MS / 5);
      }
      expect(rebuilds, 'a moving height was taken as stuck').toEqual([]);
      reading = { applied: 20n, tip: 20n };
      await tick(STUCK_MS + 1_000);
      expect(rebuilds, 'a current height was taken as stuck').toEqual([]);
      reading = { applied: 20n, tip: 25n };
      await tick(1_000);
      await tick(STUCK_MS + 1_000);
      expect(rebuilds).toEqual([false]);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** Two paid transactions with this coin that the chain never showed, which is the payer's second sign. */
const twiceNeverLanded = (holder: { neverLanded(tx: object, coins: readonly bigint[]): void }, coin = 7n): void => {
  holder.neverLanded({}, [coin]);
  holder.neverLanded({}, [coin]);
};

describe("the fee payer's DUST is read again from the chain on its own sign", () => {
  /** A holder and its clock, which the timers follow. */
  const timed = (next: (ReturnType<typeof parts> | Error)[]) => {
    vi.useFakeTimers();
    const clock = { t: 0 };
    const a = parts('a');
    const over = holderOver(a, next, clock);
    const pass = async (ms: number) => {
      clock.t += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };
    return { a, ...over, pass };
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a spend found late has it read from the chain once, and the wallet read again takes over between two payments', async () => {
    const [a, b] = [parts('a'), parts('b')];
    const { holder, rebuilds, notes } = holderOver(a, [b]);
    a.late.abort();
    twiceNeverLanded(holder);
    await settled();
    /* RED WHEN: the saved state is read again, which has lost the same DUST, or each sign starts a read of its own. */
    expect(rebuilds).toEqual([true]);
    expect(notes[0]).toContain('a DUST spend was found late');
    expect(holder.current()).toBe(a.held);
    expect(holder.settle()).toBe(b.held);
    await settled();
    expect(rebuilds).toEqual([true]);
  });

  it('a wallet that found one while it was brought up is read again as soon as it is held', async () => {
    const [a, b] = [parts('a'), parts('b')];
    a.late.abort();
    const { rebuilds } = holderOver(a, [b]);
    await settled();
    /* RED WHEN: a spend found before anybody listened is never heard of. */
    expect(rebuilds).toEqual([true]);
  });

  it('is read once an hour at most, a sign inside the hour is told at once with its time, and a wallet let go is not heard', async () => {
    const [b, c, d] = [parts('b'), parts('c'), parts('d')];
    const { a, holder, rebuilds, notes, pass } = timed([b, c, d]);
    a.late.abort();
    await pass(1);
    holder.settle();
    await pass(DUST_READ_AGAIN_EVERY_MS / 2);
    notes.length = 0;
    b.late.abort();
    /* RED WHEN: a payer that lost DUST says nothing of it for up to an hour. */
    expect(notes).toEqual([
      `a DUST spend was found late, and its change is missing: its DUST is read from the chain at ${new Date(DUST_READ_AGAIN_EVERY_MS).toLocaleTimeString()}, an hour after the last reading`
    ]);
    await pass(DUST_READ_AGAIN_EVERY_MS / 2 - 2);
    /* RED WHEN: one reading of the whole chain follows another without end. */
    expect(rebuilds).toEqual([true]);
    await pass(1);
    /* RED WHEN: a sign that came too soon is forgotten, and the payer has lost that DUST for good. */
    expect(rebuilds).toEqual([true, true]);
    holder.settle();
    await pass(2 * DUST_READ_AGAIN_EVERY_MS);
    expect(rebuilds).toEqual([true, true]);
  });

  it('a read that fails is tried again an hour on, with the wallet left in place', async () => {
    const b = parts('b');
    const { a, holder, rebuilds, pass } = timed([new Error('the indexer is away'), b]);
    a.late.abort();
    await pass(1);
    expect(holder.settle()).toBeNull();
    await pass(DUST_READ_AGAIN_EVERY_MS);
    /* RED WHEN: one failed read ends it, and the payer goes on without that DUST. */
    expect(rebuilds).toEqual([true, true]);
    expect(holder.settle()).toBe(b.held);
  });

  it('a sign given while the wallet is built from its saved state is kept when that wallet takes over', async () => {
    const [a, b, c] = [parts('a'), parts('b'), parts('c')];
    const { holder, rebuilds } = holderOver(a, [b, c]);
    holder.recover('its stream ended');
    a.late.abort();
    await settled();
    expect(rebuilds).toEqual([false]);
    holder.settle();
    await settled();
    /* RED WHEN: a wallet built from the text that still holds the spent coin clears the sign against it. */
    expect(rebuilds).toEqual([false, true]);
  });

  it('a save under way ends before the wallet is built again, so it never lands where the saved DUST was set aside', async () => {
    const order: string[] = [];
    let saved = (): void => undefined;
    const a = parts('a');
    const holder = feePayerHeld(a.held, {
      rebuild: async () => {
        order.push('build');
        return parts('b').held;
      },
      save: () =>
        new Promise<void>((resolve) => {
          saved = () => {
            order.push('saved');
            resolve();
          };
        }),
      feeGiven: () => undefined,
      note: () => undefined
    });
    void holder.save();
    await settled();
    a.late.abort();
    await settled();
    expect(order).toEqual([]);
    saved();
    await settled();
    expect(order).toEqual(['saved', 'build']);
  });
});

describe('a DUST coin in two paid transactions the chain never showed', () => {
  it('has the DUST read again only when the chain, asked once for that coin, shows it spent', async () => {
    const a = parts('a');
    const { holder, rebuilds } = holderOver(a, [parts('b')]);
    holder.neverLanded({}, [7n]);
    holder.neverLanded({}, [8n]);
    await settled();
    /* RED WHEN: the indexer is asked for every fee its owner never sent. */
    expect(a.chain.asked).toEqual([]);
    holder.neverLanded({}, [9n, 7n]);
    await settled();
    expect(a.chain.asked).toEqual([7n]);
    /* RED WHEN: a payer whose coin is spent goes on paying with it, and no fee it adds ever lands. */
    expect(rebuilds).toEqual([true]);
  });

  it('starts no read when the chain shows no spend, and its count begins again', async () => {
    const a = parts('a');
    a.chain.spent = false;
    const { holder, rebuilds } = holderOver(a, []);
    twiceNeverLanded(holder);
    await settled();
    holder.neverLanded({}, [7n]);
    await settled();
    /* RED WHEN: somebody who takes fees and sends none has the whole DUST read again, or asks the indexer each time. */
    expect(rebuilds).toEqual([]);
    expect(a.chain.asked).toEqual([7n]);
    holder.neverLanded({}, [7n]);
    await settled();
    expect(a.chain.asked).toEqual([7n, 7n]);
  });

  it('is asked for again at its next transaction when the asking failed, which is no answer', async () => {
    const a = parts('a');
    a.chain.spent = new Error('the indexer is away');
    const { holder, rebuilds, notes } = holderOver(a, [parts('b')]);
    twiceNeverLanded(holder);
    await settled();
    expect(rebuilds).toEqual([]);
    expect(notes.join()).toContain('the indexer is away');
    a.chain.spent = true;
    holder.neverLanded({}, [7n]);
    await settled();
    /* RED WHEN: an indexer that did not answer is taken for one that says the coin is unspent. */
    expect(rebuilds).toEqual([true]);
  });

  it('changes nothing when the answer comes after another wallet has taken over', async () => {
    const [a, b] = [parts('a'), parts('b')];
    const { holder, rebuilds } = holderOver(a, [b]);
    holder.recover('its stream ended');
    await settled();
    twiceNeverLanded(holder);
    holder.settle();
    await settled();
    expect(a.chain.asked).toEqual([7n]);
    /* RED WHEN: a wallet just built is read again for a coin the one before it held. */
    expect(rebuilds).toEqual([false]);
  });

  it('is counted once for one transaction asked about twice, and anew for a wallet that took over', async () => {
    const [a, b] = [parts('a'), parts('b')];
    const { holder } = holderOver(a, [b]);
    const one = {};
    holder.neverLanded(one, [7n]);
    holder.neverLanded(one, [7n]);
    holder.recover('its stream ended');
    await settled();
    holder.settle();
    holder.neverLanded({}, [7n]);
    await settled();
    /* RED WHEN: a release tried twice counts as two, or the old wallet's fees count against the new one. */
    expect([...a.chain.asked, ...b.chain.asked]).toEqual([]);
  });
});

describe('until when a fee given can land', () => {
  it('is written down after a save under way and while a wallet is being built, and never brought forward', async () => {
    const a = parts('a');
    const { holder, given, saved } = holderOver(a, [parts('b')]);
    await holder.feeGiven(500);
    holder.recover('stuck');
    await holder.feeGiven(900);
    await holder.feeGiven(700);
    await holder.save();
    /* RED WHEN: a fee given while nothing is saved is forgotten by a restart, and its coin is given twice. */
    expect(given).toEqual([500, 900, 900]);
    expect(saved).toEqual([]);
    expect(holder.lastFeeEnds()).toBe(900);
  });

  it('closes a payer that started without its coins until then, and is no fault of a payer that knows them', () => {
    const a = parts('a');
    const watch = a.held.payerDust;
    if (watch === undefined) throw new Error('no watch');
    const clock = { t: 100 };
    const known = holderOver({ ...a, held: { ...a.held, payerDust: { ...watch, lastFeeEnds: 300 } } }, [], clock);
    expect([known.holder.noFeeBefore(), known.holder.lastFeeEnds()]).toEqual([null, 300]);
    const without = { ...a.held, payerDust: { ...watch, lastFeeEnds: 300, noFeeBefore: 300 } };
    const { holder } = holderOver({ ...a, held: without }, [], clock);
    /* RED WHEN: a payer that does not know which coins are out gives one of them to somebody else. */
    expect(holder.noFeeBefore()).toBe(300);
    clock.t = 300;
    expect(holder.noFeeBefore()).toBeNull();
  });
});
