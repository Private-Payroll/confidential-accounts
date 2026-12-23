/** The device's call builder as a test stands it in: each call it is asked for is handed to the test, and nothing is built. */
import * as Ledger from '@midnightntwrk/ledger-v9';
import * as midnightTypes from '@midnightntwrk/midnight-js-types';
import type { ContractCalls } from 'vaults-core/midnight/contract-calls.js';

import { TEST_SETTINGS } from './served-state.js';

type BuildCall = ContractCalls['buildCall'];
/** One call as a device asks the builder for it. */
export type CallAsked = Parameters<BuildCall>[1];
/** One call as the builder answers it. */
export type CallBuilt = Awaited<ReturnType<BuildCall>>;
/** One call the stand-in was asked for, with the configuration it was handed and, once answered, its answer. */
export interface CallHanded {
  readonly asked: CallAsked;
  readonly zkConfig: midnightTypes.ZKConfigProvider<string>;
  built?: CallBuilt;
}

/** A real unproven transaction holding no call, so a prover stand-in is handed the kind of value it proves. */
const anEmptyUnprovenTx = () =>
  midnightTypes.LedgerTransaction.seal('v9', 'Unproven', Ledger.Transaction.fromParts(TEST_SETTINGS.networkId));

/** A call answered as one that changes nothing: an empty transaction, read as `transaction`, and the record it was handed. */
export const builtUnchanged = (asked: CallAsked, transaction?: unknown): CallBuilt => ({
  private: {
    unprovenTx: anEmptyUnprovenTx(),
    transaction,
    nextZswapLocalState: undefined,
    nextPrivateState: asked.initialPrivateState
  }
});

/** A builder that hands each call to `handed`, then answers it by `answer`, or as one that changes nothing. */
export const aCallBuilder = (
  handed: CallHanded[] = [],
  answer: (asked: CallAsked) => Promise<CallBuilt> = async (asked) => builtUnchanged(asked)
): Pick<ContractCalls, 'buildCall'> => ({
  buildCall: async (zkConfig, asked) => {
    const call: CallHanded = { asked, zkConfig };
    handed.push(call);
    call.built = await answer(asked);
    return call.built;
  }
});

/** The record a call was handed, as an object a test reads by name. */
export const recordHandedIn = ({ initialPrivateState }: CallAsked): object => {
  if (typeof initialPrivateState !== 'object' || initialPrivateState === null)
    throw new Error('this call was handed no record');
  return initialPrivateState;
};

/** One field of the record a call was handed, read by name as the circuit's own witnesses read it. */
export const fieldHandedIn = (asked: CallAsked, field: string): unknown => {
  const value: unknown = Reflect.get(recordHandedIn(asked), field);
  return value;
};
