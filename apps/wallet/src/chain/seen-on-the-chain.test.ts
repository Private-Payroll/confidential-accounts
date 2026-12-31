/** What the chain's answers about one transaction come to. */
import { describe, expect, it } from 'vitest';

import { answerFor, answerFromTransactions, isKnownStatus, ownPartOf } from './seen-on-the-chain.js';

describe('one transaction asked about under each of its identifiers', () => {
  const answers = (said: Readonly<Record<string, 'there' | 'not there' | 'silent'>>) => async (identifier: string) => {
    if (said[identifier] === 'silent') throw new Error('the indexer did not answer');
    return said[identifier] === 'there' ? ({ found: true, status: 'SUCCESS' } as const) : ({ found: false } as const);
  };

  it('is not there only when every one of them was answered', async () => {
    /* RED WHEN: one ask that failed is hidden by the "not there" of another, whichever comes first. */
    expect(await answerFor(['a', 'b'], answers({ a: 'silent', b: 'not there' }))).toBeNull();
    expect(await answerFor(['a', 'b'], answers({ a: 'not there', b: 'silent' }))).toBeNull();
    expect(await answerFor(['a', 'b'], answers({ a: 'not there', b: 'not there' }))).toEqual({ found: false });
    expect(await answerFor([], answers({}))).toBeNull();
  });

  it('is there as soon as one of them shows it, though another gave no answer', async () => {
    expect(await answerFor(['a', 'b'], answers({ a: 'silent', b: 'there' }))).toMatchObject({ found: true });
  });
});

describe('the segments are read OFF THE WIRE, not just handled once inside', () => {
  const regular = (status: string, segments: readonly { readonly id: number; readonly success: boolean }[] | null) => [
    {
      __typename: 'RegularTransaction',
      transactionResult: { status, segments }
    }
  ];

  it('THE PIN: a segment list on the wire reaches the answer', () => {
    /* RED WHEN: the segments the indexer answered are dropped on the way in. */
    const answer = answerFromTransactions(
      regular('PARTIAL_SUCCESS', [
        { id: 0, success: true },
        { id: 1, success: false }
      ])
    );
    expect(answer.found).toBe(true);
    expect(answer.found === true && answer.segments).toEqual([
      { id: 0, success: true },
      { id: 1, success: false }
    ]);
  });

  it('null segments from the server stay ABSENT, not an empty list', () => {
    const answer = answerFromTransactions(regular('FAILURE', null));
    expect(answer.found === true && answer.segments).toBeUndefined();
  });

  it('the status comes through verbatim, including one this wallet cannot read', () => {
    const answer = answerFromTransactions(regular('%future added value', null));
    expect(answer.found === true && answer.status).toBe('%future added value');
    expect(isKnownStatus('%future added value')).toBe(false);
    /* RED WHEN: a status this wallet cannot read is taken for one way or the other. */
    expect(ownPartOf(answer)).toBe('unread');
  });

  it('one that was applied is taken before one that failed, wherever it is listed', () => {
    const listed = (...statuses: readonly string[]) =>
      answerFromTransactions(statuses.flatMap((s) => regular(s, null)));
    /* RED WHEN: a payment tried twice in blocks, that failed first and then landed, reads as failed. */
    expect(listed('FAILURE', 'SUCCESS')).toMatchObject({ status: 'SUCCESS' });
    expect(listed('FAILURE', 'PARTIAL_SUCCESS')).toMatchObject({ status: 'PARTIAL_SUCCESS' });
    expect(listed('PARTIAL_SUCCESS', 'SUCCESS')).toMatchObject({ status: 'SUCCESS' });
    expect(listed('FAILURE', 'SOMETHING_NEW')).toMatchObject({ status: 'SOMETHING_NEW' });
  });

  it('only an empty reply is "not found"', () => {
    expect(answerFromTransactions([]).found).toBe(false);
    /* RED WHEN: a transaction shown with no result to read counts as one the chain does not hold. */
    expect(ownPartOf(answerFromTransactions([{ __typename: 'SomethingElse' }]))).toBe('unread');
  });
});

describe("this wallet's own part of a transaction a fee payer added to", () => {
  const partly = (segments: readonly { id: number; success: boolean }[]) =>
    ({ found: true, status: 'PARTIAL_SUCCESS', segments }) as const;

  it("is read by its own number, never by the whole transaction's status", () => {
    const beside = partly([
      { id: 0, success: true },
      { id: 7, success: true },
      { id: 9, success: false }
    ]);
    /* RED WHEN: a deposit that landed beside a payer's failing part reads as failed. */
    expect(ownPartOf(beside, [7])).toBe('landed');
    expect(ownPartOf(beside, [9])).toBe('failed');
    /* RED WHEN: money in the part that always runs reads as failed, or as not known, though it moved. */
    expect(ownPartOf(beside, [0])).toBe('landed');
    expect(ownPartOf({ found: true, status: 'PARTIAL_SUCCESS' }, [0])).toBe('landed');
    /* RED WHEN: money in two parts is told as failed, or as landed, by the second alone. */
    expect(ownPartOf(beside, [0, 9])).toBe('unread');
    /* RED WHEN: a part nobody named is taken as failed. */
    expect(ownPartOf(beside)).toBe('unread');
  });

  it('is unread where the chain does not say how that part ended, and not yet where it shows nothing', () => {
    /* RED WHEN: a part the chain gave no result for, or two that ended differently, is taken as landed or failed. */
    expect(ownPartOf(partly([{ id: 9, success: false }]), [7])).toBe('unread');
    expect(ownPartOf({ found: true, status: 'PARTIAL_SUCCESS' }, [7])).toBe('unread');
    expect(
      ownPartOf(
        partly([
          { id: 7, success: true },
          { id: 9, success: false }
        ]),
        [7, 9]
      )
    ).toBe('unread');
    expect(ownPartOf({ found: false }, [7])).toBe('not-yet');
    expect(ownPartOf(null, [7])).toBe('unread');
  });
});
