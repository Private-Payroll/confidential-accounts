/** A part too long for one code, cut into a run of codes and gathered again by a camera that sees them in any order. */
import { describe, expect, it } from 'vitest';

import { BYTES_IN_A_CODE, codesFor, EACH_SHOWN_MS, isOfARun, RunGathered, runOf } from './code-run.js';

const some = (length: number): Uint8Array => crypto.getRandomValues(new Uint8Array(length));
const gathered = (codes: readonly Uint8Array[]): Uint8Array | null => {
  const run = new RunGathered();
  let whole: Uint8Array | null = null;
  for (const code of codes) whole ??= run.add(code)?.whole ?? null;
  return whole;
};

describe('a run of codes', () => {
  it('gives back the whole, whatever order its codes are read in and however often', () => {
    for (const length of [1, BYTES_IN_A_CODE, BYTES_IN_A_CODE + 1, 1225, 2700]) {
      const whole = some(length);
      const codes = runOf(whole);
      expect(codes).toHaveLength(codesFor(length));
      expect(codes.every(isOfARun)).toBe(true);
      expect(gathered(codes)).toEqual(whole);
      expect(gathered([...codes, ...codes].reverse())).toEqual(whole);
    }
  });

  it('gives nothing while one code of it was not read, and says how many were', () => {
    const codes = runOf(some(1225));
    const run = new RunGathered();
    expect(codes.slice(1).map((code) => run.add(code)?.have)).toEqual([1, 2, 3, 4]);
    expect(run.add(codes[1] ?? some(1))).toEqual({ have: 4, of: 5, whole: null });
  });

  it('is never mixed with another one that is read at the same time', () => {
    const [one, two] = [some(1225), some(1225)];
    const [a, b] = [runOf(one), runOf(two)];
    const run = new RunGathered();
    const mixed = a.slice(0, 3).concat(b.slice(3));
    /* RED WHEN: the codes of two devices in one picture make a wallet that is neither's. */
    expect(mixed.map((code) => run.add(code)?.whole ?? null)).toEqual([null, null, null, null, null]);
    expect(a.slice(3).map((code) => run.add(code)?.whole ?? null)).toEqual([null, one]);
  });

  it('passes over a code that is damaged or no part of a run, and begins again where a piece was misread', () => {
    const whole = some(700);
    const [first = some(1), ...rest] = runOf(whole);
    const run = new RunGathered();
    for (const not of [
      new Uint8Array(),
      some(3),
      first.slice(0, 10),
      first.slice(0, -1),
      Uint8Array.of(0xc0, 0xde, 3, 3)
    ])
      expect(run.add(not)).toBeNull();
    const misread = Uint8Array.from(first, (byte, i) => (i === 50 ? byte ^ 1 : byte));
    expect([misread, ...rest].map((code) => run.add(code)?.whole ?? null)).toEqual([null, null, null]);
    /* RED WHEN: one misread code keeps the run from ever being whole, however long it is held in view. */
    expect([first, ...rest].map((code) => run.add(code)?.whole ?? null)).toEqual([null, null, whole]);
  });

  it('changes fewer than three times a second', () => {
    /* RED WHEN: the codes flash at a speed that can make a person ill. */
    expect(1000 / EACH_SHOWN_MS).toBeLessThan(3);
  });
});
