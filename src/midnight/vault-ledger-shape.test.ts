import { ChargedState, createConstructorContext, StateValue } from '@midnight-ntwrk/compact-runtime';
import { newestFacts, versionsInForce } from 'vaults-contracts/test/frozen-facts';
import type * as CompiledVault from 'vaults-contracts/vault';
import { Contract, ledger } from 'vaults-contracts/vault';
import type * as ShapeModule from 'vaults-core/midnight/vault-ledger-shape.js';
import {
  assertLedgerShapesAgree,
  assertVaultLedgerIsThisBuilds,
  compareLedgerShape,
  compiledVaultLedgerShape,
  type LedgerShape,
  shapeOfDeployedState,
  VaultLedgerShapeMismatch
} from 'vaults-core/midnight/vault-ledger-shape.js';
import { describe, expect, it, vi } from 'vitest';

/* Three vaults of older builds, read off the chain through this build's reader; each state here is built from
   the fields this build's own constructor makes, so a control that fails has noticed the contract change. */
const MEASURED_ON_CHAIN = {
  threeFields: ['cell', 'map', 'cell'],
  fourFields: ['cell', 'map', 'map', 'cell'],
  fiveFields: ['cell', 'map', 'map', 'cell', 'map']
} as const;

/** Which of this build's fields, by their order in its ledger, rebuild each of those vaults. */
const FIELDS_OF = {
  threeFields: [0, 1, 2],
  fourFields: [0, 1, 3, 2],
  fiveFields: [0, 1, 3, 2, 5]
} as const;

const flat = (...slots: string[]): LedgerShape => ({ slots, paths: slots.map((_, i) => String(i)) });

const runsNoWitness = (): never => {
  throw new Error('the control runs no circuit');
};

let canonicalOnce: Promise<ChargedState> | null = null;
/** The state this build's own vault constructor makes, read once; it runs no circuit and touches no network. */
function canonicalState(): Promise<ChargedState> {
  canonicalOnce ??= new Contract<object>({ noteToSpend: runsNoWitness, nonceSecret: runsNoWitness })
    .initialState(createConstructorContext({}, '0'.repeat(64)), { bytes: new Uint8Array(32) })
    .then((built) => built.currentContractState.data);
  return canonicalOnce;
}

/** Every field of a state, depth first, as the state holds it. */
const fieldsOf = (value: StateValue): StateValue[] =>
  value.type() === 'array' ? (value.asArray() ?? []).flatMap(fieldsOf) : [value];

/** An array state of the named fields of this build's ledger, in that order. */
const arrayOf = (every: readonly StateValue[], take: readonly number[]): StateValue => {
  let array = StateValue.newArray();
  for (const at of take) {
    const field = every[at];
    if (field === undefined) throw new Error(`this build's vault ledger has no field ${at}`);
    array = array.arrayPush(field);
  }
  return array;
};

/** A state of the named fields: flat for one group, else one nested array per group. */
const stateOfFields = async (...groups: (readonly number[])[]): Promise<{ data: ChargedState }> => {
  const every = fieldsOf((await canonicalState()).state);
  if (groups.length === 1) return { data: new ChargedState(arrayOf(every, groups[0] ?? [])) };
  let top = StateValue.newArray();
  for (const group of groups) top = top.arrayPush(arrayOf(every, group));
  return { data: new ChargedState(top) };
};

describe('two shapes, compared', () => {
  const FIVE = flat('cell', 'map', 'map', 'cell', 'map');
  const NAMES = ['account', 'notes', 'unshieldedTokens', 'payments', 'spendingCaps'];

  it('matches a vault of the same length whose every field is stored the same way, at the same path', () => {
    /* RED WHEN the comparison refuses a vault it should accept, which stops every payment. */
    expect(compareLedgerShape(FIVE, flat('cell', 'map', 'map', 'cell', 'map'), NAMES)).toEqual({ of: 'matches' });
  });

  it('refuses a vault with fewer fields, and names the ones it does not have, in order', () => {
    const verdict = compareLedgerShape(FIVE, flat(...MEASURED_ON_CHAIN.fourFields), NAMES);
    /* RED WHEN a shorter ledger is accepted, or the refusal does not say how many each side has or which are missing. */
    expect(verdict.of).toBe('differs');
    expect(verdict.of === 'differs' && verdict.why).toContain('holds 4 ledger fields');
    expect(verdict.of === 'differs' && verdict.why).toContain('compiled has 5');
    expect(verdict.of === 'differs' && verdict.why).toContain('spendingCaps');
    const shorter = compareLedgerShape(FIVE, flat(...MEASURED_ON_CHAIN.threeFields), NAMES);
    /* RED WHEN only the first missing field is named. */
    expect(shorter.of === 'differs' && shorter.why).toContain('payments, spendingCaps');
  });

  it('refuses a vault with MORE fields than this build has, and says so differently', () => {
    const verdict = compareLedgerShape(FIVE, flat('cell', 'map', 'map', 'cell', 'map', 'map'), NAMES);
    /* RED WHEN a longer ledger is accepted, or described as missing fields. */
    expect(verdict.of).toBe('differs');
    expect(verdict.of === 'differs' && verdict.why).toContain('more of them');
    expect(verdict.of === 'differs' && verdict.why).not.toContain('missing');
  });

  it('refuses a vault of the right length whose field is stored differently, naming the first such field', () => {
    const verdict = compareLedgerShape(FIVE, flat('cell', 'map', 'map', 'map', 'cell'), NAMES);
    /* RED WHEN only the count is compared, or a later disagreement is reported first. */
    expect(verdict.of === 'differs' && verdict.why).toContain('"payments"');
    expect(verdict.of === 'differs' && verdict.why).toContain('"map"');
    expect(verdict.of === 'differs' && verdict.why).toContain('"cell"');
  });

  it('refuses a vault whose fields are stored the same way at other paths, naming the first field that moved', () => {
    const nested: LedgerShape = { slots: FIVE.slots, paths: ['0.0', '0.1', '0.2', '1.0', '1.1'] };
    const verdict = compareLedgerShape(nested, FIVE, NAMES);
    /* RED WHEN only the kinds are compared: a reader of the nested ledger would read another field's value. */
    expect(verdict.of).toBe('differs');
    expect(verdict.of === 'differs' && verdict.why).toContain(
      '"account" at 0 and the vault contract this build compiled holds it at 0.0'
    );
  });

  it('gives a field with no name a position rather than the word undefined', () => {
    const verdict = compareLedgerShape(flat('cell', 'map'), flat('cell', 'cell'), ['account']);
    /* RED WHEN a contract that grew a field this build has no name for produces "undefined" on screen. */
    expect(verdict.of === 'differs' && verdict.why).toContain('field 2');
    expect(verdict.of === 'differs' && verdict.why).not.toContain('undefined');
  });

  it('cannot tell two fields of one kind apart when they are swapped, and this pins that limit', () => {
    /* RED WHEN this refuses: the chain holds no names, so two maps the other way round are the same state. */
    expect(compareLedgerShape(FIVE, flat('cell', 'map', 'map', 'cell', 'map'), [...NAMES].reverse())).toEqual({
      of: 'matches'
    });
  });

  it('the refusal names what resolves it, says nothing was spent, and carries both shapes', () => {
    let thrown: unknown;
    try {
      assertLedgerShapesAgree(FIVE, flat(...MEASURED_ON_CHAIN.fourFields), NAMES);
    } catch (e) {
      thrown = e;
    }
    /* RED WHEN a differing shape does not throw, or the refusal says nothing of money, a way out or repair. */
    expect(thrown).toBeInstanceOf(VaultLedgerShapeMismatch);
    const refusal = thrown instanceof VaultLedgerShapeMismatch ? thrown : null;
    expect(refusal?.message).toContain('Nothing was proved, submitted or spent.');
    expect(refusal?.message).toContain('Deploy a vault from this build');
    expect(refusal?.message).toContain('fixed when it is deployed');
    expect(refusal?.compiled.slots).toHaveLength(5);
    expect(refusal?.deployed.slots).toHaveLength(4);
    /* RED WHEN the assertion throws on a match, which refuses every vault. */
    expect(() => assertLedgerShapesAgree(FIVE, flat('cell', 'map', 'map', 'cell', 'map'), NAMES)).not.toThrow();
  });
});

describe('the shape of a state, read off the state', () => {
  it("reads this build's own vault as every field of its ledger, each at its path, named in declaration order", async () => {
    const { shape, fields } = await compiledVaultLedgerShape();
    /* RED WHEN a nested array of fields is read as one field, or the names are not the compiled reader's. */
    expect(fields).toEqual(Object.keys(ledger(await canonicalState())));
    expect(shape.slots).toHaveLength(fields.length);
    expect(shape.paths.every((p) => /^\d+(\.\d+)*$/u.test(p))).toBe(true);
    expect(new Set(shape.paths).size).toBe(fields.length);
  });

  it('is laid out as the newest released vault, field for field (waits on the facts being recorded again)', async () => {
    const { shape, fields } = await compiledVaultLedgerShape();
    /* RED WHEN this build's vault is not laid out as every released vault in force: one client reads all of them. */
    expect(shape.slots).toEqual([...newestFacts().vault.slots]);
    for (const [version, facts] of versionsInForce()) {
      expect(fields, `version ${version}`).toEqual(facts.vault.fields.map((f) => f.name));
    }
  });

  it('reads back the three shapes measured on chain, from states built out of those same fields', async () => {
    const { shape } = await compiledVaultLedgerShape();
    for (const name of ['threeFields', 'fourFields', 'fiveFields'] as const) {
      const read = shapeOfDeployedState(await stateOfFields(FIELDS_OF[name]));
      /* RED WHEN the reader does not report a deployed state's own kinds in order. */
      expect(read.slots, name).toEqual([...MEASURED_ON_CHAIN[name]]);
      expect(shape.slots, name).not.toEqual([...MEASURED_ON_CHAIN[name]]);
    }
  });

  it("names every field on a vault of three, which is why the compiled reader's names are not evidence", async () => {
    const threeFields = await stateOfFields(FIELDS_OF.threeFields);
    /* RED WHEN the reader stops answering with every name on a short vault, or a field past its end stops throwing. */
    expect(Object.keys(ledger(threeFields.data))).toEqual((await compiledVaultLedgerShape()).fields);
    expect(() => ledger(threeFields.data).payments).toThrow();
  });

  it('refuses a state whose top level is not an array, and one with nothing openable, never calling it empty', () => {
    const notAnArray = { data: new ChargedState(StateValue.newNull()) };
    /* RED WHEN a state that is not a ledger is read as an empty one. */
    expect(() => shapeOfDeployedState(notAnArray)).toThrow("where a contract's ledger is an array");
    for (const nothing of [undefined, null, {}, { data: {} }, { data: { state: {} } }]) {
      expect(() => shapeOfDeployedState(nothing), String(nothing)).toThrow(VaultLedgerShapeMismatch);
    }
    expect(() => shapeOfDeployedState({})).toThrow('That is not an empty vault');
  });
});

describe('the gate every deposit and every payout passes through', () => {
  it("lets a vault of this build's own shape through", async () => {
    /* RED WHEN the gate refuses the vault this build deploys, which refuses every payment. */
    await expect(assertVaultLedgerIsThisBuilds({ data: await canonicalState() })).resolves.toBeUndefined();
  });

  it('refuses each older vault, naming how many fields it holds against how many this build has', async () => {
    const { fields } = await compiledVaultLedgerShape();
    for (const name of ['threeFields', 'fourFields', 'fiveFields'] as const) {
      /* RED WHEN a vault of an older build is let through, so it could be funded or paid out of. */
      await expect(assertVaultLedgerIsThisBuilds(await stateOfFields(FIELDS_OF[name])), name).rejects.toThrow(
        `holds ${FIELDS_OF[name].length} ledger fields and the vault contract this build compiled has ${fields.length}`
      );
    }
  });

  it('refuses a vault holding every field of this build, stored the same way, but nested at other paths', async () => {
    const { fields } = await compiledVaultLedgerShape();
    const all = fields.map((_, i) => i);
    const otherCut = await stateOfFields(all.slice(0, 15), all.slice(15));
    /* RED WHEN the gate compares kinds only: the compiled reader would read a field at its own path, holding another. */
    await expect(assertVaultLedgerIsThisBuilds(otherCut)).rejects.toThrow(
      / at 0\.\d+ and the vault contract this build compiled holds it at 1\.\d+/u
    );
  });
});

describe('the compiled shape is worked out once, and a failure is not kept', () => {
  const THE_CONTRACT = '../../contracts/managed-vault/contract/index.js';

  /** Runs `body` against a fresh copy of the module whose contract is built through `wrap`. */
  async function withContract(
    wrap: (Real: typeof Contract) => unknown,
    body: (fresh: typeof ShapeModule) => Promise<void>
  ): Promise<void> {
    vi.resetModules();
    vi.doMock(THE_CONTRACT, async () => {
      const real = await vi.importActual<typeof CompiledVault>(THE_CONTRACT);
      return { ...real, Contract: wrap(real.Contract) };
    });
    try {
      await body(await import('vaults-core/midnight/vault-ledger-shape.js'));
    } finally {
      vi.doUnmock(THE_CONTRACT);
      vi.resetModules();
    }
  }

  it('retries after a failure, so one bad moment does not close the client for good', async () => {
    let builds = 0;
    const onceUnbuildable = (Real: typeof Contract): unknown =>
      class extends Real<object> {
        constructor(...args: ConstructorParameters<typeof Contract<object>>) {
          builds += 1;
          if (builds === 1) throw new Error('the contract would not build, this once');
          super(...args);
        }
      };
    await withContract(onceUnbuildable, async (fresh) => {
      await expect(fresh.compiledVaultLedgerShape()).rejects.toThrow(/would not build, this once/);
      /* RED WHEN the rejection is remembered, so every later deposit and payout is refused. */
      const second = await fresh.compiledVaultLedgerShape();
      expect(second.fields).toEqual(Object.keys(ledger(await canonicalState())));
      expect(builds).toBe(2);
    });
  });

  it('and a success is remembered, so the constructor does not run on every deposit and payout', async () => {
    let builds = 0;
    const counted = (Real: typeof Contract): unknown =>
      class extends Real<object> {
        constructor(...args: ConstructorParameters<typeof Contract<object>>) {
          builds += 1;
          super(...args);
        }
      };
    await withContract(counted, async (fresh) => {
      const first = await fresh.compiledVaultLedgerShape();
      /* RED WHEN the memo is dropped on success too. */
      expect(await fresh.compiledVaultLedgerShape()).toBe(first);
      expect(builds).toBe(1);
    });
  });
});
