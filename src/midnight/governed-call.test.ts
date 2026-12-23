/** The rule that a governed call is not built without its private state, asked by the rule, the call interface and the find. */
import { createVerifierKey } from '@midnightntwrk/midnight-js-types';
import { compiledAccountContract } from 'vaults-core/midnight/compiled-account.js';
import {
  aCallInterfaceThatRefuses,
  CIRCUITS_THAT_READ_NO_WITNESS,
  refuseACallWithoutItsPrivateState,
  whyThisCallCannotBeBuilt
} from 'vaults-core/midnight/governed-call.js';
import { accountProvidersAnswering } from 'vaults-core/testing/account-providers-a-test-hands.js';
import { served, testAddress } from 'vaults-core/testing/served-state.js';
import { describe, expect, it, vi } from 'vitest';

/** A circuit that opens with a signer check, and one the contract leaves open. */
const READS_A_WITNESS = 'propose';
const READS_NONE = 'closeDeadProposal';

/** The names a call interface for this deployment carries. */
const CIRCUITS_CARRIED: ReadonlySet<string> = new Set([READS_A_WITNESS, READS_NONE]);

const isCallable = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === 'function';

/** Calls the member `name` of `callTx` with no arguments, reached by property or by its own descriptor. */
const callNamed = (callTx: object, name: string, through: 'property' | 'descriptor'): unknown => {
  const value: unknown =
    through === 'property' ? Reflect.get(callTx, name) : Object.getOwnPropertyDescriptor(callTx, name)?.value;
  if (!isCallable(value)) throw new Error(`the interface carries no function "${name}"`);
  return value();
};

describe('the rule itself, in both directions', () => {
  // RED WHEN: the presence check stops refusing an empty string as well as `undefined`.
  it('refuses a dropped argument, however it was dropped', () => {
    for (const dropped of [undefined, '']) {
      expect(whyThisCallCannotBeBuilt(READS_A_WITNESS, dropped, CIRCUITS_THAT_READ_NO_WITNESS)).toMatch(
        /without saying where its private state is filed/
      );
    }
  });

  // RED WHEN: `null` is allowed without consulting the circuit.
  it('refuses null on a circuit that reads a witness', () => {
    expect(whyThisCallCannotBeBuilt(READS_A_WITNESS, null, CIRCUITS_THAT_READ_NO_WITNESS)).toMatch(
      /built as though it reads no private state, and it reads/
    );
  });

  // RED WHEN: a key handed to a circuit that reads none is allowed.
  it('refuses a key on a circuit that reads none', () => {
    expect(whyThisCallCannotBeBuilt(READS_NONE, 'a-key:acct', CIRCUITS_THAT_READ_NO_WITNESS)).toMatch(
      /given a private state key and reads no witness at all/
    );
  });

  // RED WHEN: the rule refuses a sound pair, which would satisfy every refusal above.
  it('allows the two sound pairs, and returns no sentence for either', () => {
    expect(whyThisCallCannotBeBuilt(READS_A_WITNESS, 'a-key:acct', CIRCUITS_THAT_READ_NO_WITNESS)).toBeNull();
    expect(whyThisCallCannotBeBuilt(READS_NONE, null, CIRCUITS_THAT_READ_NO_WITNESS)).toBeNull();
  });

  // RED WHEN: the rule judges against a set of its own instead of the one it is given.
  it('judges against the set it is given, not against one it holds', () => {
    const anotherContract: ReadonlySet<string> = new Set([READS_A_WITNESS]);
    expect(whyThisCallCannotBeBuilt(READS_A_WITNESS, null, anotherContract)).toBeNull();
    expect(whyThisCallCannotBeBuilt(READS_NONE, null, anotherContract)).toMatch(
      /built as though it reads no private state/
    );
  });

  // RED WHEN: the throwing form stops throwing, or throws on a sound pair.
  it('the refusing form throws exactly when the sentence is not null', () => {
    expect(() => refuseACallWithoutItsPrivateState(READS_A_WITNESS, null, CIRCUITS_THAT_READ_NO_WITNESS)).toThrow(
      /reads no private state/
    );
    expect(() =>
      refuseACallWithoutItsPrivateState(READS_A_WITNESS, 'a-key:acct', CIRCUITS_THAT_READ_NO_WITNESS)
    ).not.toThrow();
  });
});

describe('the call interface carries the answer, so naming a circuit is when it is judged', () => {
  const interfaceOver = (privateStateId: string | null) => {
    const called: string[] = [];
    const raw = {
      [READS_A_WITNESS]: async (...args: unknown[]) => {
        called.push(`propose:${args.length}`);
        return 'TX';
      },
      [READS_NONE]: async () => {
        called.push('closeDeadProposal');
        return 'TX';
      },
      notACircuit: 42
    };
    return {
      called,
      callTx: aCallInterfaceThatRefuses(raw, privateStateId, CIRCUITS_THAT_READ_NO_WITNESS, CIRCUITS_CARRIED)
    };
  };

  // RED WHEN: `aCallInterfaceThatRefuses` returns its argument unchanged.
  it('refuses a witness-reading circuit on an interface built with no key', async () => {
    const i = interfaceOver(null);
    await expect(i.callTx[READS_A_WITNESS](1)).rejects.toThrow(/built as though it reads no private state/);
    expect(i.called).toEqual([]);
  });

  // RED WHEN: the wrapper stops refusing a key on a circuit that reads none.
  it('refuses a no-witness circuit on an interface built with a key', async () => {
    const i = interfaceOver('a-key:acct');
    await expect(i.callTx[READS_NONE]()).rejects.toThrow(/reads no witness at all/);
    expect(i.called).toEqual([]);
  });

  // RED WHEN: the wrapper refuses a sound pair, or drops a call's arguments or its answer.
  it('lets a sound pair through, with its arguments and its answer', async () => {
    const i = interfaceOver('a-key:acct');
    await expect(i.callTx[READS_A_WITNESS](1, 2)).resolves.toBe('TX');
    expect(i.called).toEqual(['propose:2']);
    const j = interfaceOver(null);
    await expect(j.callTx[READS_NONE]()).resolves.toBe('TX');
    expect(j.called).toEqual(['closeDeadProposal']);
  });

  // RED WHEN: the wrapper stands in front of the whole object rather than in front of its calls.
  it('passes through what is not a call', () => {
    const { callTx } = interfaceOver(null);
    const neverDefined: unknown = Reflect.get(callTx, 'neverDefined');
    expect(callTx.notACircuit).toBe(42);
    expect(neverDefined).toBeUndefined();
  });

  // RED WHEN: the wrapper judges every function it is asked for, so printing the interface throws.
  it('leaves the methods every object has alone, so it can still be printed', () => {
    const withKey = interfaceOver('a-key:acct').callTx;
    const withNone = interfaceOver(null).callTx;
    const ownCheck: unknown = Reflect.get(withNone, 'hasOwnProperty');
    expect(() => `${String(withKey)}`).not.toThrow();
    expect(() => `${String(withNone)}`).not.toThrow();
    expect(ownCheck).toBe(Object.prototype.hasOwnProperty);
    expect(Object.hasOwn(withNone, READS_A_WITNESS)).toBe(true);
    expect(Object.keys(withNone)).toContain(READS_A_WITNESS);
  });

  // RED WHEN: the guard decides what is a circuit from the object's own properties instead of the names given.
  it('guards by the names it was given, whatever shape the interface has', async () => {
    class OnAPrototype {
      async [READS_A_WITNESS]() {
        return 'TX';
      }

      alsoOnThePrototype() {
        return 'NOT A CIRCUIT';
      }
    }
    const callTx = aCallInterfaceThatRefuses(new OnAPrototype(), null, CIRCUITS_THAT_READ_NO_WITNESS, CIRCUITS_CARRIED);
    await expect(callTx[READS_A_WITNESS]()).rejects.toThrow(/built as though it reads no private state/);
    expect(callTx.alsoOnThePrototype()).toBe('NOT A CIRCUIT');
  });

  // RED WHEN: the `getOwnPropertyDescriptor` trap is removed.
  it('refuses through the descriptor as well as through the property', async () => {
    await expect(callNamed(interfaceOver(null).callTx, READS_A_WITNESS, 'descriptor')).rejects.toThrow(
      /built as though it reads no private state/
    );
    await expect(callNamed(interfaceOver('a-key:acct').callTx, READS_A_WITNESS, 'descriptor')).resolves.toBe('TX');
  });
});

describe("the set is the contract's, and a dropped one says so", () => {
  // RED WHEN: a circuit the contract leaves free of witnesses is dropped from the set.
  it('holds every circuit on this contract that reads no witness', () => {
    expect([...CIRCUITS_THAT_READ_NO_WITNESS].sort()).toEqual([
      'approveVaultChange',
      'closeDeadProposal',
      'recordBatchFromVault',
      'recordPaymentFromVault',
      'removalCount',
      'vaultGovernance'
    ]);
  });

  // RED WHEN: the rule reaches `has` on a dropped set and throws a TypeError instead of naming it.
  it('names a dropped set rather than dereferencing it', () => {
    // Called through Reflect.apply because the types forbid the dropped set this case hands it.
    const said: unknown = Reflect.apply(whyThisCallCannotBeBuilt, undefined, [
      READS_A_WITNESS,
      'a-key:acct',
      undefined
    ]);
    expect(said).toMatch(/nothing said which of this contract's circuits read no witness/);
    expect(() =>
      Reflect.apply(refuseACallWithoutItsPrivateState, undefined, [READS_A_WITNESS, 'a-key:acct', null])
    ).toThrow(/nothing said which of this contract's circuits read no witness/);
  });
});

describe('the find requires the answer and hands back an interface that refuses', () => {
  // The find imports the SDK when called, so this mock governs it.
  const findWith = async (privateStateId: string | null) => {
    vi.resetModules();
    const built: unknown[] = [];
    vi.doMock('@midnightntwrk/midnight-js-contracts', () => ({
      verifyContractState: async () => undefined,
      createCircuitCallTxInterface: (_p: unknown, _c: unknown, _a: unknown, key: unknown) => {
        built.push(key);
        return { [READS_A_WITNESS]: async () => 'TX', [READS_NONE]: async () => 'TX' };
      }
    }));
    const { findDeployedPartialContract } = await import('vaults-core/midnight/partial-contract.js');
    const providers = accountProvidersAnswering({
      publicDataProvider: { queryContractState: async () => served({ operation: () => undefined }) },
      zkConfigProvider: { getVerifierKeys: async (ids) => ids.map((id) => [id, createVerifierKey(new Uint8Array())]) }
    });
    const found = await findDeployedPartialContract(providers, {
      compiledContract: await compiledAccountContract('contracts/managed'),
      contractAddress: testAddress(1),
      privateStateId
    });
    return { found, built };
  };

  // RED WHEN: the find returns the SDK's call interface unwrapped.
  it('an interface found with no key refuses the circuits that read one', async () => {
    const { found } = await findWith(null);
    await expect(callNamed(found.callTx, READS_A_WITNESS, 'property')).rejects.toThrow(
      /built as though it reads no private state/
    );
  });

  // The SDK refuses a `null` id, so no key reaches it as no id at all.
  // RED WHEN: the find changes the key it was given, or hands the SDK `null`.
  it('hands the scheme the key it was given unchanged, and no key as no id', async () => {
    expect((await findWith(null)).built).toEqual([undefined]);
    expect((await findWith('a-key:acct')).built).toEqual(['a-key:acct']);
  });

  // RED WHEN: the find refuses a sound pair.
  it('an interface found with a key calls the circuits that read one', async () => {
    const { found } = await findWith('a-key:acct');
    await expect(callNamed(found.callTx, READS_A_WITNESS, 'property')).resolves.toBe('TX');
  });
});
