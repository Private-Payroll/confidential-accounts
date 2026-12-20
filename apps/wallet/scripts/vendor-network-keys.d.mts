/* Types for this plain-JavaScript module, which runs under Node before anything is built. */

/** The ledger's own circuits the wallet proves with, as the wallet serves them. */
export declare const LEDGER_CIRCUITS: readonly string[];
/** The hash the ledger release declares for each file of a circuit it publishes one for, by served path. */
export declare const LEDGER_DECLARED: Readonly<Record<string, string>>;
/** The bucket and the trusted-setup host the ledger's keys are fetched from. */
export declare const BUCKET: string;
export declare const TRUSTED_SETUP: string;
/** The host a ledger circuit file is fetched from. */
export declare function ledgerSourceOf(relPath: string): string;
/** The lines refusing a ledger circuit file whose bytes are not the declared ones, or null. */
export declare function declaredRefusal(relPath: string, hash: string, from: string): string[] | null;
export declare function droppedRefusal(relPath: string, url: string, cause: unknown): string[];
/** Every folder of ledger circuit files the keys folder or the pins hold, one generation deep. */
export declare function ledgerFoldersOf(input: {
  keysDir: string;
  artefacts: Record<string, { bytes: number; sha256: string }>;
  circuits: readonly string[];
}): string[];
/** The suffixes of a circuit's three files: its prover key, its verifier key and the circuit. */
export declare const SUFFIXES: readonly string[];
/** A circuit whose size is read: what a refusal calls it, its file, and which prover reads it. */
export interface SizedCircuit {
  readonly label: string;
  readonly ir: string;
  readonly kind: 'contract' | 'network';
}
/** The circuits beside `listed` whose sizes say which parameters the wallet needs: the registry's and the ledger's, each once. */
export declare function everyOtherCircuit(input: {
  listed: readonly SizedCircuit[];
  repoRoot: string;
  keysDir: string;
  circuits?: readonly string[];
}): SizedCircuit[];
/** The parameter sizes a run vendors, sorted, and a refusal naming any asked size no circuit needs. */
export declare function sizesToVendor(input: { needs: readonly number[]; asked: readonly number[] | null }): {
  sizes: number[];
  refusal: string | null;
};
/** Pins every run must still agree with, by parameter file name. */
export declare const KNOWN_PINS: Readonly<Record<string, string>>;
