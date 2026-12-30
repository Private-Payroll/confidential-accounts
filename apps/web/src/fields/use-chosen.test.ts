// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { CHOICE, type Offered, useChosen } from './use-chosen.js';

interface Row {
  readonly id: string;
  readonly address: string;
}
const row = (id: string, address = `at ${id}`): Row => ({ id, address });
const read = (...rows: Row[]): Offered<Row> => ({ of: 'read', value: rows });
const NOT_READ: Offered<Row> = { of: 'unreadable' };
const drawn = (offered: Offered<Row>, first?: string) =>
  renderHook(
    ({ now }: { now: Offered<Row> }) =>
      useChosen(now, (r) => r.id, {
        sameTo: (a, b) => a.address === b.address,
        ...(first === undefined ? {} : { first })
      }),
    { initialProps: { now: offered } }
  );

describe('a choice from a list that is read again', () => {
  /* RED WHEN: any of these is told as another, or a control goes on showing a choice that is gone or changed. */
  it('says apart a choice that stands, is being read, could not be read, is gone and has changed', () => {
    const { result, rerender } = drawn(read(row('a'), row('b')));
    act(() => result.current.choose('a'));
    const says = (now: Offered<Row>) => {
      rerender({ now });
      return [result.current.stands, result.current.value, result.current.seen?.address];
    };
    expect(says(read(row('b'), row('a')))).toEqual([CHOICE.chosen, 'a', 'at a']);
    expect(says(null)).toEqual([CHOICE.reading, 'a', 'at a']);
    expect(says(NOT_READ)).toEqual([CHOICE.unread, 'a', 'at a']);
    expect(says(read(row('b')))).toEqual([CHOICE.gone, '', 'at a']);
    expect(says(read(row('a', 'elsewhere'), row('b')))).toEqual([CHOICE.changed, '', 'at a']);
    act(() => result.current.choose('a'));
    expect(says(read(row('a', 'elsewhere')))).toEqual([CHOICE.chosen, 'a', 'elsewhere']);
  });

  /* RED WHEN: one of several is chosen for the person, or the one there is has to be. */
  it('fills in a list of one when it is first drawn, and nothing of a longer one', () => {
    expect(drawn(read(row('a'))).result.current).toMatchObject({ stands: CHOICE.chosen, value: 'a' });
    expect(drawn(read(row('a'), row('b'))).result.current).toMatchObject({
      stands: CHOICE.none,
      value: '',
      seen: null
    });
  });

  /* RED WHEN: a list that comes down to one later fills that one in, whether or not something was chosen before. */
  it('fills in nothing once a list was drawn', () => {
    const several = drawn(read(row('a'), row('b')));
    several.rerender({ now: read(row('b')) });
    expect(several.result.current.stands).toBe(CHOICE.none);
    const one = drawn(read(row('a')));
    one.rerender({ now: read(row('b')) });
    expect(one.result.current).toMatchObject({ stands: CHOICE.gone, seen: row('a') });
  });

  /* RED WHEN: a list not read yet counts as the first drawing of it, so a company's one vault has to be chosen. */
  it('waits for the list before it fills anything in', () => {
    const { result, rerender } = drawn(null);
    expect(result.current.stands).toBe(CHOICE.reading);
    rerender({ now: NOT_READ });
    expect(result.current.stands).toBe(CHOICE.unread);
    rerender({ now: read(row('a')) });
    expect(result.current).toMatchObject({ stands: CHOICE.chosen, value: 'a' });
  });

  /* RED WHEN: the row a form was opened for, missing when it opens, is replaced by the only one there is. */
  it('starts at the row it was opened for, and at none when that row is not there', () => {
    expect(drawn(read(row('a'), row('b')), 'b').result.current).toMatchObject({ stands: CHOICE.chosen, value: 'b' });
    expect(drawn(read(row('a')), 'b').result.current).toMatchObject({ stands: CHOICE.none, seen: null });
  });

  /* RED WHEN: a name the list does not hold becomes the choice. */
  it('takes no row the list does not hold', () => {
    const { result } = drawn(read(row('a'), row('b')));
    act(() => result.current.choose('c'));
    expect(result.current.stands).toBe(CHOICE.none);
  });
});
