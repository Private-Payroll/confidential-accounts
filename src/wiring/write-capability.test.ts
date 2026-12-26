/** What a deployment is told when it has nobody to pay a fee, reached without funding a wallet. */
import { describe, expect, it } from 'vitest';

import { refusalForCapability } from './write-capability.js';

/* A capability as configuration may hand it at run time, which its type cannot describe: the rule's own reason to exist. */
const refusalForShape = (shape: unknown): unknown => Reflect.apply(refusalForCapability, undefined, [shape]);

describe('a deployment is told when it can pay no fee', () => {
  it('says nothing at all when a payer is there', () => {
    // RED WHEN: the rule refuses a payer, or asks for anything besides one: a key, a password, a file.
    expect(refusalForCapability({ sponsor: { addFeeToHandBack: async (tx) => ({ finalised: tx }) } })).toBeNull();
  });

  it('refuses with nothing wired, and says what still works', () => {
    // RED WHEN: absence is taken for a payer, or a watcher cannot be told from a broken writer.
    const said = refusalForCapability(undefined);
    expect(said).toContain('nothing is wired to pay the transaction fee');
    expect(said).toContain('Reading an account, its balances and its open rounds works');
    // RED WHEN: the refusal names a file, a command or a variable; it may be read in a health route, not a terminal.
    expect(said).not.toMatch(/\.command|npm run|[A-Z]{3,}_[A-Z_]+/);
  });

  it('refuses a payer that cannot add a fee', () => {
    // RED WHEN: the object is trusted because it exists, though a partly configured deployment hands one with holes.
    for (const holed of [{}, { sponsor: undefined }, { sponsor: {} }, { sponsor: { addFeeToHandBack: 'yes' } }])
      expect(refusalForShape(holed)).toContain('pay the transaction fee');
  });
});
