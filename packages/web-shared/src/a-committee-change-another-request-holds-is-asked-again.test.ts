// A committee change's signatures or send that another request holds are asked again, never handed on as a failure.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ANOTHER_REQUEST_HOLDS_IT } from '../../../src/core/another-request-holds-it.js';
import { WRITE_OVERDUE_AFTER_MS } from '../../../src/core/chain-write-bound.js';
import { type ServiceCall, superAdminAsks } from './records-source.js';

const A = 'aa'.repeat(32);
const B = 'bb'.repeat(32);
const HELD = {
  nothingWasSent: true,
  error: 'another request is changing who holds this contract right now.',
  ...ANOTHER_REQUEST_HOLDS_IT
};
const signature = (address: string) => ({ address, counter: '1', index: 0, signature: { tag: 't', value: '00' } });
const BODY = { to: { committee: [], threshold: 1 }, signatures: [signature(A), signature(B)] };

/** A call that answers each ask in turn, and keeps the bodies it was asked with. */
const answering = (...answers: (() => unknown)[]) => {
  const asked: unknown[] = [];
  const call: ServiceCall = (_path, init) => {
    asked.push(JSON.parse(String(init?.body)));
    const next = answers[asked.length - 1] ?? answers[answers.length - 1]!;
    return Promise.resolve().then(next);
  };
  return { call, asked };
};
/** A super admin's asks of company acc_1 over `call`. */
const asksOver = (call: ServiceCall) => superAdminAsks(call, 'acc_1', () => Promise.resolve(null));
const refusedAs = (body: unknown) => () => {
  throw Object.assign(new Error('refused'), { status: 409, body });
};
/** The write's answer, with every pause it takes between asks run at once. */
const settled = async <T>(p: Promise<T>): Promise<T> => {
  const out = p.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  );
  await vi.runAllTimersAsync();
  const done = await out;
  if ('error' in done) throw done.error;
  return done.value;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('A COMMITTEE CHANGE ANOTHER REQUEST HOLDS IS ASKED AGAIN', () => {
  it('a send answered as held is sent again, and its answer handed on', async () => {
    const { call, asked } = answering(refusedAs(HELD), () => ({ sent: true }));
    /* RED WHEN: a send held by another request is handed to the person as a failure. */
    expect(await settled(asksOver(call).send({ address: A }, {}))).toEqual({ sent: true });
    expect(asked).toHaveLength(2);
  });

  it("only the held contracts' signatures are given again, and the answer holds every contract's result", async () => {
    const { call, asked } = answering(
      () => ({
        results: [
          { address: A, state: 'kept', have: 1, required: 2 },
          { address: B, state: 'refused', ...HELD }
        ]
      }),
      () => ({ results: [{ address: B, state: 'kept', have: 2, required: 2 }] })
    );
    const answer = await settled(asksOver(call).keep(BODY, {}));
    /* RED WHEN: a contract another request held is left unkept, or a signature kept already is given again. */
    expect(answer).toEqual({
      results: [
        { address: A, state: 'kept', have: 1, required: 2 },
        { address: B, state: 'kept', have: 2, required: 2 }
      ]
    });
    expect(asked).toEqual([BODY, { ...BODY, signatures: [signature(B)] }]);
  });

  it('a refusal that is not held is handed on at once, and one still held is handed on after the last ask', async () => {
    const other = answering(refusedAs({ nothingWasSent: true, error: 'the chain could not be asked.' }));
    /* RED WHEN: a refusal other than held is asked again. */
    await expect(settled(asksOver(other.call).send({}, {}))).rejects.toThrow('refused');
    expect(other.asked).toHaveLength(1);
    const held = answering(refusedAs(HELD));
    /* RED WHEN: a write held for good is asked without end. */
    await expect(settled(asksOver(held.call).send({}, {}))).rejects.toThrow('refused');
    expect(held.asked.length).toBeGreaterThan(1);
  });

  it("is asked again at the pause each held answer gives, for as long as the holding request's claim can last", async () => {
    const times: number[] = [];
    const start = Date.now();
    const call: ServiceCall = () => {
      times.push(Date.now() - start);
      return Promise.reject(
        Object.assign(new Error('refused'), { status: 409, body: { ...HELD, retryAfterSeconds: 10 } })
      );
    };
    await expect(settled(asksOver(call).send({}, {}))).rejects.toThrow('refused');
    /* RED WHEN: the pause is not the answer's, or the asks stop before the claim could have lapsed or go on past it. */
    expect(times.slice(1).map((t, i) => t - times[i]!)).toEqual(times.slice(1).map(() => 10_000));
    expect(times.at(-2)).toBeLessThan(WRITE_OVERDUE_AFTER_MS);
    expect(times.at(-1)).toBeGreaterThanOrEqual(WRITE_OVERDUE_AFTER_MS);
  });
});
