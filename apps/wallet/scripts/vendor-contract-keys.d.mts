/* Types for this plain-JavaScript module, which runs under Node before anything is built. */
import type { ReleasedContract } from 'midnight-identity/wallet/released-versions';

export interface ServedContractFile {
  readonly contract: ReleasedContract;
  readonly circuit: string;
  /** Its path in the contract's own folder, the same in the compile and under the wallet's keys. */
  readonly file: string;
  /** The call of Midnight.js's provider that reads it. */
  readonly read: 'getProverKey' | 'getVerifierKey' | 'getZKIR';
}

export declare function contractFilesServed(input: {
  account: readonly string[];
  vaultProved: readonly string[];
  vaultDeployed: readonly string[];
  registry: readonly string[];
}): ServedContractFile[];

export declare function servedPathsOf(files: readonly ServedContractFile[]): string[];

export declare function vendorContractKeys(input: {
  contract: ReleasedContract;
  /** The folder the contract's compile wrote, from the repository's root. */
  compiled: string;
  files: readonly ServedContractFile[];
  /** The SHA-256, hex, of the manifest this build pins for the contract. */
  pinned: string | undefined;
  repoRoot: string;
  keysDir: string;
  log?: (line: string) => void;
}): Promise<number>;
