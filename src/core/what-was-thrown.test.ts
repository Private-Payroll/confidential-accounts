/** Checks the one way a thrown value is told: its own message and name, or the value itself when it carries none. */
import { describe, expect, it } from 'vitest';

import { messageOf, nameOf } from './what-was-thrown.js';

describe('a thrown value, told in its own words', () => {
  it('TELLS AN ERROR BY ITS MESSAGE AND NAME, ANYTHING ELSE CARRYING THEM THE SAME, AND THE REST AS IT IS', () => {
    // RED WHEN: a thrown value is told by anything but its own words, or one carrying none is told as something it never said.
    expect([messageOf(new RangeError('out of range')), nameOf(new RangeError('out of range'))]).toEqual([
      'out of range',
      'RangeError'
    ]);
    expect([
      messageOf({ message: 'refused', name: 'Refused' }),
      nameOf({ message: 'refused', name: 'Refused' })
    ]).toEqual(['refused', 'Refused']);
    expect([messageOf('the node did not answer'), nameOf('the node did not answer')]).toEqual([
      'the node did not answer',
      'Error'
    ]);
    expect([messageOf({ message: 7 }), messageOf(null), nameOf({ name: 7 })]).toEqual([
      '[object Object]',
      'null',
      'Error'
    ]);
  });
});
