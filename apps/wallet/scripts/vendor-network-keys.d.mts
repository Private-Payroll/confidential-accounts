/* Types for this plain-JavaScript module, which runs under Node before anything is built. */

/** Where the wallet SDK's provider looks for each ledger circuit's files, by the location a proof names. */
export declare const NETWORK_CIRCUITS: Readonly<Record<string, string>>;
export declare const networkFilesServed: readonly string[];

export declare function vendorNetworkCircuits(input: {
  into: string;
  source?: string;
  log?: (line: string) => void;
}): Promise<number>;
export declare function vendorParameters(input: {
  sizes: readonly number[];
  into: string;
  source?: string;
  log?: (line: string) => void;
}): Promise<number>;

/** A circuit whose size is read: what a refusal calls it, its file, and which prover reads it. */
export interface SizedCircuit {
  readonly label: string;
  readonly ir: string;
  readonly kind: 'contract' | 'network';
}
export declare function everyOtherCircuit(input: {
  listed: readonly SizedCircuit[];
  repoRoot: string;
  keysDir: string;
}): SizedCircuit[];
export declare function sizesToVendor(input: { needs: readonly number[]; asked: readonly number[] | null }): {
  sizes: number[];
  refusal: string | null;
};
