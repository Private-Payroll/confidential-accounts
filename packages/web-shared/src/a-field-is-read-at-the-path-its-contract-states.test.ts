/** A ledger field is found at the whole path its compiled contract states, flat or nested, and nowhere else. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { fieldAt, fieldPathsOf } from 'vaults-core/midnight/ledger-field-paths.js';
import { describe, expect, it } from 'vitest';

const fixture = (n: string): unknown =>
  JSON.parse(
    readFileSync(
      fileURLToPath(new URL(`../../../contracts/fixtures/ledger-limit/${n}/contract-info.json`, import.meta.url)),
      'utf8'
    )
  );

describe('A FIELD IS READ AT THE PATH ITS CONTRACT STATES', () => {
  it('reads a flat field as one step and a nested field as two', () => {
    const flat = fieldPathsOf(fixture('fifteen'));
    const nested = fieldPathsOf(fixture('twenty-four'));
    // RED WHEN: a bare index is not read as a one-step path, or an array index loses a step.
    expect(flat.find((f) => f.name === 'f14')?.path).toEqual([14]);
    expect(nested.find((f) => f.name === 'f0')?.path).toEqual([0, 0]);
    expect(nested.find((f) => f.name === 'f23')?.path).toEqual([1, 14]);
  });

  it('places a field only at its whole path', () => {
    const nested = fieldPathsOf(fixture('twenty-four'));
    // RED WHEN: the start of a path is taken for the field at that first step.
    expect(fieldAt(nested, [1])).toBeUndefined();
    expect(fieldAt(nested, [1, 4])?.name).toBe('f13');
    // RED WHEN: a step inside the field is taken for a step of its path.
    expect(fieldAt(nested, [1, 4, 1])?.name).toBe('f13');
    // RED WHEN: steps that lead to no field are read as some field.
    expect(() => fieldAt(nested, [2])).toThrow(/no ledger field sits at \[2\]/u);
    expect(() => fieldAt(nested, [1, 15])).toThrow(/no ledger field sits at \[1, 15\]/u);
  });

  it('refuses a field table in a shape it does not know', () => {
    // RED WHEN: an index written as text is read as a path.
    expect(() => fieldPathsOf({ ledger: [{ name: 'f0', index: '0' }] })).toThrow(/not in the shape this reader knows/u);
    expect(() => fieldPathsOf({})).toThrow(/not in the shape this reader knows/u);
  });
});
