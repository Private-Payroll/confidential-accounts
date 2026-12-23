/** The circuits that read no witness, derived from the compiled contract and compared with the set calls are judged by. */
import { fileURLToPath } from 'node:url';

import { ARTIFACTS, readContract } from 'vaults-contracts/scripts/artifact-scan';
import { DEPLOYED_CIRCUITS } from 'vaults-core/midnight/deferral.js';
import { CIRCUITS_THAT_READ_NO_WITNESS } from 'vaults-core/midnight/governed-call.js';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Both directions apart, as two failures, so the negative controls below can break each input and watch it report. */
export const disagreement = (
  readsNoWitness: readonly string[],
  circuitsDriven: readonly string[],
  declaredAsReadingNone: ReadonlySet<string>
): { treatedAsNeedingState: string[]; treatedAsNeedingNone: string[] } => {
  const derived = new Set(readsNoWitness.filter((name) => circuitsDriven.includes(name)));
  return {
    /* Reads nothing, and this client hands it a key anyway. The silent one. */
    treatedAsNeedingState: [...derived].filter((name) => !declaredAsReadingNone.has(name)).sort(),
    /* Reads something, and this client hands it nothing. The loud one. */
    treatedAsNeedingNone: [...declaredAsReadingNone].filter((name) => !derived.has(name)).sort()
  };
};

describe('the circuits that read no witness', () => {
  const account = () => readContract(ROOT, ARTIFACTS[0]);
  // Every circuit a call interface carries.
  const judged = () => [...DEPLOYED_CIRCUITS];

  it('is DERIVED from the compiled contract and agrees with the set the client checks with', async () => {
    const model = await account();
    const readsNone = model.circuits.filter((c) => c.witnesses.length === 0).map((c) => c.name);

    expect(
      disagreement(readsNone, judged(), CIRCUITS_THAT_READ_NO_WITNESS),
      'the contract and the set this client checks calls against no longer agree. A circuit ' +
        'under "treatedAsNeedingState" reads nothing and is being handed the calling device\'s ' +
        'record anyway, which succeeds and then has that record written back after the call ' +
        'settles; one under "treatedAsNeedingNone" reads a witness and is being handed nothing, ' +
        'which runs it against no private state at all'
    ).toEqual({ treatedAsNeedingState: [], treatedAsNeedingNone: [] });
  });

  // RED WHEN: the artefact reader reports every circuit, or none, as reading no witness.
  it('the artefact reader actually distinguishes the two, measured on this contract', async () => {
    const model = await account();
    const readsNone = model.circuits
      .filter((c) => c.witnesses.length === 0)
      .map((c) => c.name)
      .sort();
    const readsSome = model.circuits
      .filter((c) => c.witnesses.length > 0)
      .map((c) => c.name)
      .sort();

    expect(
      readsNone.length,
      'no circuit on this contract reads no witness, which cannot be true ' + 'while the sweep exists'
    ).toBeGreaterThan(0);
    expect(
      readsSome.length,
      'no circuit on this contract reads any witness, so the reader is not ' +
        'seeing through the helper the signer checks live in'
    ).toBeGreaterThan(0);
    expect(readsSome, 'the two calls this whole product rests on stopped reading a signer witness').toEqual(
      expect.arrayContaining(['approve', 'propose'])
    );
  });

  // RED WHEN: a circuit that reads no witness is missing from the set, and so is handed a key it does not read.
  it.each([
    'approveVaultChange',
    'recordBatchFromVault',
    'recordPaymentFromVault',
    'removalCount',
    'vaultGovernance',
    'closeDeadProposal'
  ])("reports it when %s falls off the client's set while still reading nothing", async (dropped) => {
    const model = await account();
    const readsNone = model.circuits.filter((c) => c.witnesses.length === 0).map((c) => c.name);

    expect(
      readsNone,
      `${dropped} no longer reads no witness, so this control is about the wrong ` + 'circuit'
    ).toContain(dropped);

    const narrowed = new Set([...CIRCUITS_THAT_READ_NO_WITNESS].filter((n) => n !== dropped));
    expect(disagreement(readsNone, judged(), narrowed)).toEqual({
      treatedAsNeedingState: [dropped],
      treatedAsNeedingNone: []
    });
  });

  // RED WHEN: a circuit that reads a witness is on the set, and so runs against no private state.
  it('reports it when a circuit that reads a witness is listed as reading none', async () => {
    const model = await account();
    const readsNone = model.circuits.filter((c) => c.witnesses.length === 0).map((c) => c.name);

    expect(disagreement(readsNone, judged(), new Set([...CIRCUITS_THAT_READ_NO_WITNESS, 'approve']))).toEqual({
      treatedAsNeedingState: [],
      treatedAsNeedingNone: ['approve']
    });
  });

  // RED WHEN: an emptied set is reported short of any circuit that reads nothing.
  it('reports every one of them when the list is emptied', async () => {
    const model = await account();
    const readsNone = model.circuits.filter((c) => c.witnesses.length === 0).map((c) => c.name);

    expect(disagreement(readsNone, judged(), new Set())).toEqual({
      treatedAsNeedingState: [
        'approveVaultChange',
        'closeDeadProposal',
        'recordBatchFromVault',
        'recordPaymentFromVault',
        'removalCount',
        'vaultGovernance'
      ],
      treatedAsNeedingNone: []
    });
  });

  // RED WHEN: a circuit on the set gains a witness and the set is not changed.
  it('reports it when the sweep gains a witness and the list has not caught up', async () => {
    const model = await account();
    const readsNone = model.circuits
      .filter((c) => c.witnesses.length === 0 && c.name !== 'closeDeadProposal')
      .map((c) => c.name);

    expect(disagreement(readsNone, judged(), CIRCUITS_THAT_READ_NO_WITNESS)).toEqual({
      treatedAsNeedingState: [],
      treatedAsNeedingNone: ['closeDeadProposal']
    });
  });
});
