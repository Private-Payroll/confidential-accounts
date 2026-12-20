/** The compiled account contract: its generated code, its witnesses and its keys on disk, as deploys and calls take it. */
import type { CompiledContract } from '@midnightntwrk/compact-js/effect/CompiledContract';

import type { Contract } from '../../contracts/managed/contract/index.js';
import type { AccountPrivateState } from '../../contracts/src/witnesses.js';

/** The account contract as its generated code declares it, over a device's private state. */
export type AccountContract = Contract<AccountPrivateState>;

/** The account contract with its witnesses and its proving and verifier keys attached. */
export type CompiledAccount = CompiledContract<AccountContract, AccountPrivateState>;

/**
 * Builds the compiled account contract from the artefacts at `artifacts` (`contracts/managed`).
 * Imported only when called: the generated code loads a WebAssembly runtime a browser page cannot start with.
 */
export async function compiledAccountContract(artifacts: string): Promise<CompiledAccount> {
  const [{ make, withCompiledFileAssets, withWitnesses }, { Contract }, { witnesses }] = await Promise.all([
    import('@midnightntwrk/compact-js/effect/CompiledContract'),
    import('../../contracts/managed/contract/index.js'),
    import('../../contracts/src/witnesses.js')
  ]);
  return make<AccountContract>('ConfidentialAccount', Contract).pipe(
    withWitnesses(witnesses),
    withCompiledFileAssets(artifacts)
  );
}
