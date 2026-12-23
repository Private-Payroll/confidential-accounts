import type * as Runtime from '@midnight-ntwrk/compact-runtime';
import { contractCallsOf } from 'vaults-core/midnight/contract-call-built.js';

/** The signer-tree pieces of the contract runtime a holder is read off the account's signer tree with. */
export const accountTreeOf = (runtime: typeof Runtime) => ({
  StateBoundedMerkleTree: runtime.StateBoundedMerkleTree,
  CompactTypeBytes: runtime.CompactTypeBytes,
  CompactTypeMerkleTreeDigest: runtime.CompactTypeMerkleTreeDigest
});

/** What every contract builder in this wallet loads when it is first needed. A call names its network each time it is made,
 * so nothing here is fixed to one. */
export const contractPieces = async () => {
  const [ledger, runtime, contracts, account, { compiledAccount }, types, providers, modules] = await Promise.all([
    import('@midnightntwrk/ledger-v9'),
    import('@midnight-ntwrk/compact-runtime'),
    import('@midnightntwrk/midnight-js-contracts'),
    import('vaults-contracts/account'),
    import('vaults-contracts/account/compiled'),
    import('@midnightntwrk/midnight-js-types'),
    import('vaults-core/midnight/providers.js'),
    import('vaults-core/midnight/contract-modules.js')
  ]);
  const registry = await import('vaults-contracts/registry');
  return {
    ledger,
    runtime,
    account,
    compiledAccount,
    registry,
    contracts: contractCallsOf({
      contracts,
      types,
      ledger,
      ContractState: runtime.ContractState,
      settingsFor: providers.transactionSettingsFor,
      accountModuleFor: modules.accountModuleFor
    })
  };
};
