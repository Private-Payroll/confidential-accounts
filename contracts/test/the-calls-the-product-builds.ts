/*
 * The contract calls and deploys a test builds, made the one way the product makes them: Midnight.js's builders wrapped by
 * `contractCallsOf`. A test that needs a builder to hand back what the ledger never would passes its own stand-in for one builder.
 */
import * as runtime from '@midnight-ntwrk/compact-runtime';
import * as L from '@midnightntwrk/ledger-v9';
import * as midnightContracts from '@midnightntwrk/midnight-js-contracts';
import * as types from '@midnightntwrk/midnight-js-types';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';
import { type ContractCalls } from 'vaults-core/midnight/contract-calls.js';
import { accountModuleFor } from 'vaults-core/midnight/contract-modules.js';
import { transactionSettingsFor } from 'vaults-core/midnight/providers.js';

type Midnight = typeof midnightContracts;

/** The product's call and deploy builders over the Midnight.js package given, whole. */
export const callsBuiltBy = (sdk: Midnight): ContractCalls =>
  contractCallsOf({
    contracts: sdk,
    types,
    ledger: L,
    ContractState: runtime.ContractState,
    settingsFor: transactionSettingsFor,
    accountModuleFor
  });

/** The product's call and deploy builders over Midnight.js, with `over` standing in for any of its builders by name. */
export const callsTheProductBuilds = (over: Partial<Record<keyof Midnight, unknown>> = {}): ContractCalls =>
  callsBuiltBy(
    new Proxy(midnightContracts, {
      get: (sdk, name) =>
        typeof name === 'string' && Object.hasOwn(over, name) ? Reflect.get(over, name) : Reflect.get(sdk, name)
    })
  );

/** The bytes a call is built over: the contract's state, the commitment tree, and the chain's parameters. */
export const readFrom = (contract: { serialize(): Uint8Array }, zswap?: { serialize(): Uint8Array }) => ({
  contract: contract.serialize(),
  zswap: (zswap ?? new L.ZswapChainState()).serialize(),
  parameters: L.LedgerParameters.initialParameters().serialize()
});
