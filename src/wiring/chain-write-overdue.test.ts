/** A fee that never settles holds the lane of its payer; once it is overdue, each later one is told the payer is busy at
 * once, and the ledger says what it is waiting on. */
import type { FeePayer } from 'vaults-core/midnight/ledger.js';
import { OUR_PAYER_ANSWERS_WITHIN_MS } from 'vaults-core/midnight/payer-time.js';
import { FeeNotPaid } from 'vaults-core/midnight/sponsor.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { A_DEPLOYMENT } from '../server/company-vaults.test-support.js';
import { finishedUntil, inAnHour } from './a-finished-transaction.test-support.js';
import { ChainLedger } from './chain.js';
import type { LaneClock } from './chain-write-lane.js';

const OVERDUE_MS = 40;
const fastClock = { now: () => Date.now(), overdueAfterMs: OVERDUE_MS };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A payer whose first fee is added only when told, and every later one at once. */
const stalling = () => {
  let release = (): void => undefined;
  const stuck = new Promise<void>((r) => {
    release = r;
  });
  const named: string[] = [];
  let asked = 0;
  const payer: FeePayer = {
    oneAtATime: true,
    payingFor: (id) => {
      named.push(id);
    },
    addFeeToHandBack: async (tx) => {
      asked += 1;
      if (asked === 1) await stuck;
      return { finalised: tx };
    }
  };
  return { payer, named, asked: () => asked, release };
};

/** The chain ledger over `payer` and nothing underneath, asked for one fee for a company. */
const over = (payer: FeePayer | undefined, clock?: LaneClock) => {
  const inner = new Proxy(Object.create(null), {
    get: () => () => Promise.reject(new Error('no fee asks the ledger underneath'))
  });
  const ledger = new ChainLedger(inner, A_DEPLOYMENT, payer && { sponsor: payer }, clock);
  const fee = (company: string) => {
    const asked = ledger.feeAddedTo(company, 'a call', finishedUntil(inAnHour()));
    asked.catch(() => undefined);
    return asked;
  };
  return { ledger, fee };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('a fee that takes longer than it should', () => {
  /* RED WHEN: a later fee queues behind an overdue one, or a company turned away is named to the payer. */
  it('turns a later one away at once, and those already queued, none of them asked for', async () => {
    const { payer, named, asked } = stalling();
    const { fee } = over(payer, fastClock);
    void fee('a');
    const queued = fee('b');
    await expect(queued).rejects.toBeInstanceOf(FeeNotPaid);
    await expect(fee('c')).rejects.toBeInstanceOf(FeeNotPaid);
    expect(asked()).toBe(1);
    expect(named).toEqual(['a']);
  });

  /* RED WHEN: the refusal says a write may have reached the chain, that something was sent, or names a company. */
  it('says the payer is busy with another fee, and that nothing was sent', async () => {
    const { payer } = stalling();
    const { fee } = over(payer, fastClock);
    void fee('acc_first');
    await sleep(OVERDUE_MS + 30);
    const refused: unknown = await fee('acc_second').catch((e: unknown) => e);
    expect(refused).toMatchObject({ nothingWasSent: true, code: 'fee-not-paid' });
    expect(String(refused)).toMatch(
      /the fee payer is busy with another fee, asked for \d+ seconds ago, .* No fee was paid and nothing was sent\. Try again in a minute\.$/u
    );
    expect(String(refused)).not.toMatch(/acc_|reached the chain|second time|server/u);
  });

  /* RED WHEN: becoming overdue releases the lane, or a fee turned away while it waited is still asked for when it frees. */
  it('lets nothing run beside it, and the next go once it settles', async () => {
    const { payer, asked, release } = stalling();
    const { fee } = over(payer, fastClock);
    const a = fee('a');
    await expect(fee('early')).rejects.toBeInstanceOf(FeeNotPaid);
    release();
    await expect(a).resolves.toHaveProperty('tx');
    await expect(fee('after')).resolves.toHaveProperty('tx');
    expect(asked()).toBe(2);
  });

  /* RED WHEN: a later fee is refused behind one that is not yet overdue. */
  it('one that settles in time keeps the queue as it was', async () => {
    const { payer, asked, release } = stalling();
    const { fee } = over(payer, { ...fastClock, overdueAfterMs: 5_000 });
    const both = [fee('a'), fee('b')];
    await sleep(OVERDUE_MS);
    expect(asked()).toBe(1);
    release();
    await Promise.all(both);
    expect(asked()).toBe(2);
  });
});

describe('what the ledger says it is waiting on', () => {
  /* RED WHEN: it answers something while idle, stops naming the fee, its start or its queue, or names the company. */
  it('names what the fee is for, its start, its age and its queue, and never the company', async () => {
    let t = Date.parse('2026-09-10T08:00:00.000Z');
    const { payer, release } = stalling();
    const { ledger, fee } = over(payer, { now: () => t, overdueAfterMs: 60_000 });
    expect(ledger.writeInFlight(), 'idle, and it says something is in flight').toBeNull();
    const both = [fee('acc_secret_company'), fee('acc_other_company')];
    await sleep(5);
    t += 12_500;
    const seen = ledger.writeInFlight();
    expect(seen).toEqual({
      what: 'a call',
      since: '2026-09-10T08:00:00.000Z',
      seconds: 12,
      overdue: false,
      waiting: 1
    });
    expect(JSON.stringify(seen), 'the company is named').not.toMatch(/acc_/u);
    /* RED WHEN: overdue is not judged by the clock the fee started under. */
    t += 60_000;
    expect(ledger.writeInFlight()?.overdue).toBe(true);
    release();
    await Promise.all(both);
    /* RED WHEN: a settled lane still reports the last fee as running. */
    expect(ledger.writeInFlight()).toBeNull();
  });

  /* RED WHEN: a deployment with no payer reports a lane. */
  it('a deployment that pays no fee has nothing in flight', () => {
    expect(over(undefined).ledger.writeInFlight()).toBeNull();
  });

  /* RED WHEN: the lane and the person waiting have two limits, so later ones wait on a fee its own person gave up on. */
  it('a fee is overdue when the person it is for stops waiting for it', async () => {
    vi.useFakeTimers();
    const { payer } = stalling();
    const { ledger, fee } = over(payer);
    void fee('a');
    await vi.advanceTimersByTimeAsync(OUR_PAYER_ANSWERS_WITHIN_MS - 1);
    expect(ledger.writeInFlight()?.overdue).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ledger.writeInFlight()?.overdue).toBe(true);
  });
});
