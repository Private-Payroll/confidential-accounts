/** Which of the node's refusals say that a wallet's DUST must be read again. */
import { expect, it } from 'vitest';

import { dustRefusals } from './dust-refused.js';

const SPENT = { custom: 196 };
const PROOF = { custom: 170 };

it('reads the DUST again when one coin is called spent twice, two passes apart', () => {
  const dust = dustRefusals();
  expect(dust.refused(SPENT, [1n, 2n])).toBe(false);
  dust.passed();
  /* RED WHEN: a spend that the next pass would find has everything read again. */
  expect(dust.refused(SPENT, [2n])).toBe(false);
  dust.passed();
  expect(dust.refused(SPENT, [3n])).toBe(false);
  /* RED WHEN: the second refusal moves the first, so presses close together never add up. */
  expect(dust.refused(SPENT, [2n])).toBe(true);
  /* RED WHEN: what was read again is judged by the refusals before it. */
  expect(dust.refused(SPENT, [1n])).toBe(false);
});

it('reads it again for the first refused proof alone, and for nothing else the node says', () => {
  const dust = dustRefusals();
  expect(dust.refused({ custom: null }, [1n])).toBe(false);
  expect(dust.refused({ custom: 104 }, [1n])).toBe(false);
  expect(dust.refused(PROOF, [1n])).toBe(true);
  /* RED WHEN: a proof refused for another cause begins the DUST again at every press. */
  expect(dust.refused(PROOF, [1n])).toBe(false);
});
