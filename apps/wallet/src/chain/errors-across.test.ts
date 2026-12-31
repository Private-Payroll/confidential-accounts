// @vitest-environment node
/** An error is the same error on the other side: what a caller asks of it, and the words a person reads. */
import { StorageError } from 'midnight-identity/store';
import { MayStillLand } from 'vaults-web-shared/hand-over.js';
import { describe, expect, it } from 'vitest';

import { describeFailure } from '../lib/failure-text.js';
import { BalanceRefused, NoOneCoinCovers } from './balance-refused.js';
import { acrossAs, isMadeAgain, madeAgain } from './errors-across.js';
import { FeeRefused, OwnFeeNotPaid } from './fee-refused.js';
import { SendRefused } from './send-record.js';

const across = (e: unknown): Error => madeAgain(structuredClone(acrossAs(e)));

/** As the wallet SDK's own failures are: a tag, fields and a chain of causes, some with no words. */
class Tagged extends Error {
  readonly _tag = 'Wallet.InsufficientFunds';
  readonly tokenType = 'dust';
  readonly amount = 5n;
  readonly held = new Map([['a', 1]]);
}

describe('an error crosses', () => {
  it.each([
    new BalanceRefused('no'),
    new NoOneCoinCovers('02ab', 7n),
    new FeeRefused('it paid nothing', 'nothing'),
    new OwnFeeNotPaid('just-used', 'the DUST was just used', 'just used'),
    new SendRefused('not-saved', { cause: new Error('the disk is full') }),
    new StorageError('newer', 'a newer version wrote it'),
    new MayStillLand('It was handed over', { cause: new Error('no answer') })
  ])('as itself: $name', (error) => {
    const again = across(error);
    /* RED WHEN: a caller that asks what an error is gets another answer than before it crossed. */
    expect(again).toBeInstanceOf(error.constructor);
    expect(isMadeAgain(acrossAs(error))).toBe(true);
    expect({ ...again }).toEqual({ ...error });
    expect(describeFailure(again)).toBe(describeFailure(error));
  });

  it('in the same words, with every cause and field a person is told of', () => {
    const error = new Error('it could not be proved', {
      cause: new AggregateError([new Tagged('too little'), 'text'], 'two of them', {
        cause: new Error('', { cause: { _tag: 'Fail', error: new Tagged('refused by the ledger') } })
      })
    });
    /* RED WHEN: the words a person reads change because the failure happened in the worker. */
    expect(describeFailure(across(error))).toBe(describeFailure(error));
    expect(isMadeAgain(acrossAs(error))).toBe(false);
  });

  it('whatever it carries that cannot be copied, and whatever was thrown', () => {
    const odd = Object.assign(new Error('odd'), {
      act: () => 1,
      held: new WeakMap(),
      nested: { deep: () => 1 },
      kept: { a: [1] }
    });
    expect(across(odd)).toMatchObject({ message: 'odd' });
    expect(across('just words').message).toBe('just words');
    const circle: Error = new Error('round');
    circle.cause = circle;
    expect(across(circle).message).toBe('round');
  });
});
