// @vitest-environment jsdom
import type { ContractState } from '@midnightntwrk/ledger-v9';
import { describe, expect, it } from 'vitest';

import { CREATION_STEPS } from '../../../../src/midnight/deferral.js';
import { owedStepOf } from './creation-chain.js';

/* An account whose keys cannot be read is still read by its circuits' names, so a finished creation is never waited on. */
const holding = (names: readonly string[]): Pick<ContractState, 'operations'> => ({ operations: () => [...names] });
const [first, second, third] = CREATION_STEPS;

describe('A FINISHED CREATION IS READ BY ITS CIRCUITS', () => {
  it('IS FINISHED WHEN EVERY LATER STEP IS ON, WHATEVER CAN BE READ OF THEIR KEYS', () => {
    /* RED WHEN: an account whose keys cannot be read reads as not finished, and the wallet waits for ever. */
    expect(owedStepOf(holding([...first, ...second, ...third]))).toBeNull();
    /* RED WHEN: an account missing one third-step circuit reads as finished. */
    expect(owedStepOf(holding([...first, ...second, ...third.slice(1)]))).toBe(2);
  });

  it('IS NOT READ AT ALL WHEN ITS CIRCUITS CANNOT BE LISTED', () => {
    const unread = new Error('the circuits could not be listed');
    const failing = {
      operations: () => {
        throw unread;
      }
    };
    /* RED WHEN: a state whose circuits cannot be listed is read as owing its first later step. */
    expect(() => owedStepOf(failing)).toThrow(unread);
  });

  it('OWES THE STEPS IN ORDER: THE SECOND UNTIL ALL OF IT IS ON, THEN THE THIRD', () => {
    /* RED WHEN: the third step is owed while the second has not wholly landed, so its update is sent too early. */
    expect(owedStepOf(holding([...first]))).toBe(1);
    expect(owedStepOf(holding([...first, ...second.slice(1), ...third]))).toBe(1);
    expect(owedStepOf(holding([...first, ...second]))).toBe(2);
  });
});
