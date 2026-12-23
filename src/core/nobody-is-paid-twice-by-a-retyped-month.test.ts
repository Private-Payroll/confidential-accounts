/**
 * A month typed a second way is not a second payroll: a period is read as a month where it enters, the double-payment refusal compares months, and next month's run still goes through.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { canonicalPeriod } from './payroll.js';

const AUGUST = '2026-08';

describe('a period is a month, not the text somebody typed', () => {
  it('reads the same month out of every way a person types it', () => {
    /* RED WHEN the surrounding whitespace of a retyped month is compared rather than removed. */
    expect(canonicalPeriod('2026-08 ')).toBe(AUGUST);
    expect(canonicalPeriod(' 2026-08')).toBe(AUGUST);
    expect(canonicalPeriod('\t2026-08\n')).toBe(AUGUST);
    /* RED WHEN a month written without its leading zero is not read as that month. */
    expect(canonicalPeriod('2026-8')).toBe(AUGUST);
    expect(canonicalPeriod(' 2026-8 ')).toBe(AUGUST);
    /* RED WHEN a month already written the one way is changed by being read. */
    expect(canonicalPeriod(AUGUST)).toBe(AUGUST);
    expect(canonicalPeriod('2026-12')).toBe('2026-12');
    expect(canonicalPeriod('2026-01')).toBe('2026-01');
    expect(canonicalPeriod('2026-1')).toBe('2026-01');
  });

  it('refuses a string that names no month, and the refusal says what to write', () => {
    /* RED WHEN a month number outside a year is taken, so a thirteenth month and a real one are two periods at once. */
    for (const notAMonth of ['2026-13', '2026-00', '2026-0', '2026-99']) {
      expect(() => canonicalPeriod(notAMonth)).toThrow(/does not name a pay period/);
    }
    /* RED WHEN anything that is not a year and a month is accepted, each a period of its own downstream. */
    for (const notAPeriod of [
      '',
      '   ',
      'August 2026',
      '2026-08-01',
      '26-08',
      '2026',
      'x',
      '2026/08',
      '02026-08',
      '2026-08x'
    ]) {
      expect(() => canonicalPeriod(notAPeriod)).toThrow(/does not name a pay period/);
    }
    /* RED WHEN the refusal stops naming the form that resolves it, sending a person back to retyping. */
    expect(() => canonicalPeriod('August 2026')).toThrow(/2026-08 is August 2026/);
    /* RED WHEN the refusal stops quoting what was sent, the only way to see a space nobody can see. */
    expect(() => canonicalPeriod('Aug-2026')).toThrow(/"Aug-2026"/);
  });
});

describe('the served routes hand the period to the same reader', () => {
  // A text check: it sees that no route hands the service an unread period, not a route that reads one and passes another.
  const sourceOf = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');

  it('no served route takes a month to draw a run with, and the route that keeps a run refuses one not written as a month', () => {
    const served = ['index', 'account-routes', 'sign-in-routes'].map((f) => sourceOf(`../server/${f}.ts`)).join('\n');
    /* RED WHEN a route takes a period off a request again, to draw a run on the service. */
    expect(served).not.toMatch(/\bb\.period\b/);
    /* RED WHEN the route that keeps a run drawn on a device stops asking whether its month is written as a month, by the one reader. */
    expect(sourceOf('../server/run-routes.ts')).toMatch(/runFilingRefusal\(company, /);
    expect(sourceOf('../../packages/core/src/core/run-filing.ts')).toMatch(
      /canonicalPeriod\(r\.period\) !== r\.period/
    );
  });
});
