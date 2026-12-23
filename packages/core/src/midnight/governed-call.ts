/** Whether a governed call may be built, as one rule every call builder and call interface asks. */
import { accountCircuitsProvedBy } from './deferral.js';
import { ACCOUNT_CIRCUITS_A_VAULT_CALLS } from './vault-contract.js';

/**
 * Where a call's private state is filed, or `null` for a circuit that reads no
 * witness; `undefined` is a dropped argument.
 */
export type PrivateStateAnswer = string | null;

/**
 * The account contract's circuits that, with everything they call, read none of its witnesses: those a vault's call
 * proves and the one anyone may prove, since neither prover holds a signer's secret.
 */
export const CIRCUITS_THAT_READ_NO_WITNESS: ReadonlySet<string> = new Set([
  ...ACCOUNT_CIRCUITS_A_VAULT_CALLS,
  ...accountCircuitsProvedBy('anyone')
]);

/**
 * Why this call may not be built, or `null` when it may.
 * @param circuit the circuit being called
 * @param privateStateId where the call's private state is filed, or `null` for a circuit that reads no witness
 * @param circuitsThatReadNoWitness the called contract's circuits that read no witness
 * @returns the refusal as a sentence, or `null`
 */
export const whyThisCallCannotBeBuilt = (
  circuit: string,
  privateStateId: PrivateStateAnswer | undefined,
  circuitsThatReadNoWitness: ReadonlySet<string>
): string | null => {
  // The scheme omits a falsy key and then runs the circuit with no private state at all, silently.
  if (privateStateId === undefined || privateStateId === '') {
    return (
      `the "${circuit}" call was built without saying where its private state is filed. ` +
      'Pass the key the call was prepared with, or null for a circuit that reads no ' +
      'witness. Passing nothing runs the circuit against no private state at all.'
    );
  }
  // Checked so a caller that drops the set gets this sentence, not a TypeError about `has`.
  if (circuitsThatReadNoWitness === undefined || circuitsThatReadNoWitness === null) {
    return (
      `the "${circuit}" call could not be judged: nothing said which of this contract's ` +
      'circuits read no witness. That list belongs to the contract being called, and without ' +
      'it there is no answer to give rather than a permissive one.'
    );
  }
  const readsNoWitness = circuitsThatReadNoWitness.has(circuit);
  if (privateStateId === null && !readsNoWitness) {
    return (
      `the "${circuit}" call was built as though it reads no private state, and it reads ` +
      'one. A circuit that opens with a signer check cannot run without the calling ' +
      "device's own record; pass the key the call was prepared with."
    );
  }
  if (privateStateId !== null && readsNoWitness) {
    return (
      `the "${circuit}" call was given a private state key and reads no witness at all. ` +
      'Pass null: asking for a record it will not read makes a device that holds none ' +
      'unable to make a call the contract deliberately leaves open to anybody.'
    );
  }
  return null;
};

/**
 * The same rule, as a refusal.
 * @throws Error naming why the call may not be built
 */
export const refuseACallWithoutItsPrivateState = (
  circuit: string,
  privateStateId: PrivateStateAnswer | undefined,
  circuitsThatReadNoWitness: ReadonlySet<string>
): void => {
  const why = whyThisCallCannotBeBuilt(circuit, privateStateId, circuitsThatReadNoWitness);
  if (why !== null) throw new Error(why);
};

const isCallable = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === 'function';

/**
 * The call interface with the rule asked each time a circuit is called, as a rejected promise when it refuses.
 * @param circuitsTheInterfaceCarries the deployment's circuit names, so prototype members and other keys pass untouched
 */
export const aCallInterfaceThatRefuses = <T extends object>(
  callTx: T,
  privateStateId: PrivateStateAnswer,
  circuitsThatReadNoWitness: ReadonlySet<string>,
  circuitsTheInterfaceCarries: ReadonlySet<string>
): T => {
  // Names are passed in, not read off the object, so a change in how the scheme builds the interface cannot bypass this.
  const isACircuit = (property: string | symbol): property is string =>
    typeof property === 'string' && circuitsTheInterfaceCarries.has(property);

  const guarded =
    (property: string, value: (...args: unknown[]) => unknown) =>
    async (...args: unknown[]): Promise<unknown> => {
      refuseACallWithoutItsPrivateState(property, privateStateId, circuitsThatReadNoWitness);
      return value.apply(callTx, args);
    };

  return new Proxy(callTx, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (!isACircuit(property) || !isCallable(value)) return value;
      return guarded(property, value);
    },
    // Guarded here too: a property's descriptor is a second way to reach the same function.
    getOwnPropertyDescriptor(target, property) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, property);
      if (descriptor === undefined || !isACircuit(property)) return descriptor;
      // Replacing an accessor's or a non-configurable property's value makes the language throw a proxy error.
      const { value } = descriptor;
      if (!isCallable(value) || descriptor.configurable !== true) return descriptor;
      return { ...descriptor, value: guarded(property, value) };
    }
  });
};
