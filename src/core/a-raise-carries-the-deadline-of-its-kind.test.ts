/** A proposal's raise deadline, and how long an unlanded raise holds what it names, by how the account opens it. */
import { describe, expect, it } from 'vitest';

import {
  CLOCK_AHEAD_SECONDS,
  GOVERNANCE_LIFE_SECONDS,
  RAISE_WINDOW_SECONDS,
  raiseByOf,
  raiseHoldsWhatItNamesAt,
  raiseKindOf
} from './proposal-filing.js';

const AT = '2026-12-01T00:00:00.000Z';
const AT_S = Date.parse(AT) / 1000;

describe('a raise carries the deadline of its kind', () => {
  /* RED WHEN: a run's raise is given any deadline but one raise window from when it was written down. */
  it('a run may land for one raise window', () => {
    expect(Number(raiseByOf(AT, 'run'))).toBe(AT_S + RAISE_WINDOW_SECONDS);
  });

  /* RED WHEN: a governance raise's deadline is not the account's governance life, less a clock running ahead. */
  it("a governance raise may land, and expires, at the account's governance life less the clock margin", () => {
    expect(Number(raiseByOf(AT, 'governance'))).toBe(AT_S + GOVERNANCE_LIFE_SECONDS - CLOCK_AHEAD_SECONDS);
  });

  /* RED WHEN: an unlanded governance raise stops holding what it names before its deadline, or a run's holds past a day. */
  it('an unlanded raise holds what it names until its own deadline, and a deadline past its kind is held by none', () => {
    const governance = raiseByOf(AT, 'governance');
    const sixDaysOn = (AT_S + 6 * 86_400) * 1000;
    expect(raiseHoldsWhatItNamesAt(governance, AT_S * 1000, 'governance')).toBe(true);
    expect(raiseHoldsWhatItNamesAt(governance, sixDaysOn, 'governance')).toBe(true);
    expect(raiseHoldsWhatItNamesAt(governance, AT_S * 1000, 'run')).toBe(false);
    expect(raiseHoldsWhatItNamesAt(raiseByOf(AT, 'run'), AT_S * 1000, 'run')).toBe(true);
  });

  /* RED WHEN: a kind the account opens as a run is raised with a governance deadline, or the other way round. */
  it('payments and secret runs are raised as runs, every other kind as governance', () => {
    expect(['payroll', 'transfer', 'vault-secret'].map(raiseKindOf)).toEqual(['run', 'run', 'run']);
    expect(['add-signer', 'adopt-vault', 'pay-key', 'retire-vault'].map(raiseKindOf)).toEqual([
      'governance',
      'governance',
      'governance',
      'governance'
    ]);
  });
});
