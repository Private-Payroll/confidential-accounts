/**
 * **THE PAGE JUDGES NO COMMITTEE BY THE ROSTER.** The committee is the super admins' keys, so a key no signer holds is as
 * good as any. Its vault routes, `vaultServiceOver`, run over a stand-in for the service's answers.
 */
import { describe, expect, it } from 'vitest';

import { type Hex } from '../../../src/core/crypto.js';
import { readRoutesOver } from '../../../src/testing/service-routes-in-memory.js';
import { vaultServiceOver } from '../../../src/testing/writes-over-a-send.js';

const k = (n: number) => ({ tag: 'schnorr', value: n.toString(16).padStart(2, '0').repeat(32) });
const VAULT = 'ab'.repeat(32) as Hex;

const serviceAnswering = (answers: Record<string, unknown>) =>
  vaultServiceOver(
    readRoutesOver(
      async (path) => {
        const found = Object.entries(answers).find(([suffix]) => path.endsWith(suffix));
        if (!found) throw new Error(`nothing answers ${path}`);
        return found[1];
      },
      { directory: 'empty', newest: 'none-entered' }
    ),
    'acc_1'
  );

describe('A COMMITTEE THE SERVICE REPORTS', () => {
  it('A VAULT HELD BY A COMMITTEE WITH A KEY NO ROSTER ENTRY NAMES IS READ AS IT IS SERVED, AND ITS SET-UP FINISHES', async () => {
    const held = {
      vault: VAULT,
      onChain: true,
      heldByCommittee: true,
      committee: { committee: [k(1), k(9)], threshold: 2 },
      authority: { committee: [k(1), k(9)], threshold: 2, counter: '1', shape: 'committee' }
    };
    /* RED WHEN: the page reads such a vault as not held - its set-up then never finishes. */
    expect(await serviceAnswering({ [`/vaults/${VAULT}/chain`]: held }).chain(VAULT)).toEqual(held);
  });
});

describe('THE COMMITTEE A NEW VAULT IS HANDED TO', () => {
  it('IS THE ONE OFFERED, A KEY NO ROSTER ENTRY NAMES AMONG ITS KEYS', async () => {
    const owed = {
      vault: VAULT,
      onChain: true,
      heldByCommittee: false,
      committee: { committee: [k(1), k(9)], threshold: 2 },
      authority: { committee: [k(5)], threshold: 1, counter: '0', shape: 'one-key' }
    };
    /* RED WHEN: the committee offered for the handover is taken away for a key no signer holds - the vault is then never handed over. */
    expect((await serviceAnswering({ [`/vaults/${VAULT}/chain`]: owed }).chain(VAULT)).committee).toEqual({
      committee: [k(1), k(9)],
      threshold: 2
    });
  });
});
