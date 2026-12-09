/** The compiled company account contract a vault's circuit runs when it calls the account it was created for. */
import {
  canonicalContractAddress,
  type ContractAddress,
  type ContractModuleProvider,
  type ContractState,
  type CrossContractInputs,
  type ModuleThunk
} from '@midnight-ntwrk/compact-runtime';

const loadAccountModule: ModuleThunk = () => import('../../contracts/managed/contract/index.js');

const moduleProviderFor = (account: ContractAddress): ContractModuleProvider => ({
  resolve: (callee) => (callee === account ? loadAccountModule : undefined)
});

/**
 * Answers the compiled company account contract for `accountAddress` and nothing for any other callee.
 * @throws CompactError when `accountAddress` is not a contract address.
 */
export const accountModuleFor = (accountAddress: string): ContractModuleProvider =>
  moduleProviderFor(canonicalContractAddress(accountAddress));

/**
 * What a vault circuit run through `createCircuitContext` needs to call its company account: the module above and
 * the account's state at the block the call is built on. Any other callee gets neither.
 * @throws CompactError when `accountAddress` is not a contract address.
 */
export const crossContractInputsFor = (
  accountAddress: string,
  accountStateAt: (blockHash: string) => Promise<ContractState | undefined>
): CrossContractInputs => {
  const account = canonicalContractAddress(accountAddress);
  return {
    stateProvider: {
      getContractState: async (blockHash, address) => (address === account ? accountStateAt(blockHash) : undefined)
    },
    moduleProvider: moduleProviderFor(account)
  };
};
