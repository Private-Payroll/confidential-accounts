/**
 * The bytes of the state a simulated account would serve as the chain's: the simulator hands its state out as `unknown`,
 * and this reads the one thing a wallet or a server reads of it, its serialization, and refuses anything else.
 */
export const stateBytesServedBy = (sim: { readonly contractStateForCall: unknown }): Uint8Array => {
  const state = sim.contractStateForCall;
  const serialize: unknown = typeof state === 'object' && state !== null ? Reflect.get(state, 'serialize') : undefined;
  if (typeof serialize !== 'function')
    throw new Error('the simulated account serves a state that cannot be serialized');
  const bytes: unknown = Reflect.apply(serialize, state, []);
  if (!(bytes instanceof Uint8Array))
    throw new Error('the simulated account serialized its state to something other than bytes');
  return bytes;
};
