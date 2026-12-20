/** The compiled vault's own check of a call's arguments, run before any circuit work, for tests that record a call. */
import { Contract, type ImpureCircuits } from '../../../contracts/managed-vault/contract/index.js';

const noWitness = (): never => {
  throw new Error('no witness is read before the arguments are checked');
};
const PAST_THE_CHECK = new Error('the arguments were taken');

/**
 * What the compiled vault's argument check says of `args` for `circuit`, or undefined when it takes them.
 * @param args the arguments after the context, as a call builder was handed them
 */
export async function argumentRefusal(
  circuit: keyof ImpureCircuits<undefined>,
  args: readonly unknown[]
): Promise<string | undefined> {
  const vault = new Contract<undefined>({ noteToSpend: noWitness, nonceSecret: noWitness });
  /* A context that passes the circuit's own context check and stops the call at its first step past the arguments,
     where the context is copied. Untyped on purpose: the arguments reach the check as a call builder hands them. */
  const context = {
    callContext: { currentQueryContext: {} },
    get callProofDataTrace(): never {
      throw PAST_THE_CHECK;
    }
  };
  const ran: unknown = Reflect.apply(vault.impureCircuits[circuit], vault.impureCircuits, [context, ...args]);
  return Promise.resolve(ran).then(
    () => 'the call ran past its arguments with no context to run in',
    (e: unknown) => (e === PAST_THE_CHECK ? undefined : e instanceof Error ? e.message : String(e))
  );
}
