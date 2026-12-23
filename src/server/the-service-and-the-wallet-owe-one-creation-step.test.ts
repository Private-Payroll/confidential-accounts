/** The service reads the owed step of a company's creation off an account state by the rule the wallet reads it by. */
import { ContractState } from '@midnightntwrk/ledger-v9';
import { CREATION_STEPS, DEPLOYED_CIRCUITS, owedCreationStep, PLUGIN_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { keyFileAround, operationHolding } from 'vaults-core/testing/an-operation-holding.js';
import { describe, expect, it } from 'vitest';

import { creationChecks } from './account-creation-checks.js';

const keyOf = (circuit: string) => keyFileAround(`the key of ${circuit}`);
const KEYS = new Map([...DEPLOYED_CIRCUITS, ...PLUGIN_CIRCUITS].map((c) => [c, keyOf(c)] as const));
const notAsked = (what: string) => async (): Promise<never> => {
  throw new Error(`this test never asks for ${what}`);
};
const { owedStepIn } = creationChecks({
  readers: { proven: notAsked('a transaction') },
  expected: {
    stateOf: notAsked("the deploy's state"),
    firstKeys: notAsked("the first step's keys"),
    allKeys: async () => KEYS,
    foundingSealed: notAsked('the founding seal'),
    insertDataToSign: notAsked("a step's signed bytes"),
    verifier: notAsked('a signature check')
  }
});

const holding = (circuits: readonly string[], keyFor = keyOf): ContractState => {
  const state = new ContractState();
  for (const c of circuits) state.setOperation(c, operationHolding(keyFor(c)));
  return state;
};
const [first, second, third] = CREATION_STEPS;
/* The wallet's read: the circuits' names alone, by the one rule. */
const owedByName = (state: ContractState) => {
  const names = new Set(state.operations().map((n) => (typeof n === 'string' ? n : new TextDecoder().decode(n))));
  return owedCreationStep((c) => names.has(c));
};

describe('THE SERVICE AND THE WALLET OWE ONE CREATION STEP', () => {
  it('agree on every state a creation passes through, a step landed in part included', async () => {
    const states = [
      [...first],
      [...first, ...second.slice(1)],
      [...first, ...second],
      [...first, ...second, ...third.slice(1)],
      [...first, ...second.slice(1), ...third],
      [...first, ...second, ...third]
    ];
    for (const circuits of states) {
      const state = holding(circuits);
      /* RED WHEN: the service reads another step owed than the wallet for one state, as on a step landed in part. */
      expect(await owedStepIn(state)).toBe(owedByName(state));
    }
  });

  it('owes a step on an account one of whose circuits holds a key this build did not compile', async () => {
    const swapped = third[0];
    const state = holding([...first, ...second, ...third], (c) =>
      c === swapped ? keyFileAround('another key') : keyOf(c)
    );
    expect(owedByName(state)).toBeNull();
    /* RED WHEN: the service reads an account holding another key as finished, as the wallet reading names alone does. */
    expect(await owedStepIn(state)).toBe(1);
  });

  it('owes nothing on a finished account whose super admins turned its plug-ins on, and the first step on a swapped plug-in', async () => {
    const on = holding([...first, ...second, ...third, ...PLUGIN_CIRCUITS]);
    /* RED WHEN: the service reads a company holding its plug-ins as one whose creation never finished. */
    expect(await owedStepIn(on)).toBeNull();
    const swapped = holding([...first, ...second, ...third, ...PLUGIN_CIRCUITS], (c) =>
      c === PLUGIN_CIRCUITS[0] ? keyFileAround('another key') : keyOf(c)
    );
    /* RED WHEN: a plug-in holding a key this build did not compile goes unread. */
    expect(await owedStepIn(swapped)).toBe(1);
  });
});
