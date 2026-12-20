/* Types for this plain-JavaScript module, which runs under Node before anything is built. */

/** The served paths under `folders` that a pin or a file on disk holds but `expected` (every path the run walked) does not. */
export declare function staleKeysOf(input: {
  keysDir: string;
  artefacts: Record<string, { bytes: number; sha256: string }>;
  folders: readonly string[];
  expected: readonly string[];
}): string[];

/** Moves each stale file into `graveyard` (never deletes) and drops its pin; returns how many files moved. */
export declare function pruneStale(input: {
  keysDir: string;
  artefacts: Record<string, { bytes: number; sha256: string }>;
  stale: readonly string[];
  graveyard: string;
  stamp: string;
}): number;

/** Refuses stale keys by name (returns 1) unless `prune`, which moves them and returns 0; returns 0 when none are stale. */
export declare function pruneOrRefuse(input: {
  keysDir: string;
  artefacts: Record<string, { bytes: number; sha256: string }>;
  folders: readonly string[];
  expected: readonly string[];
  prune: boolean;
  graveyard: string;
  stamp: string;
  log?: (line: string) => void;
  /** The command the refusal tells the reader to run with --prune. */
  command?: string;
}): number;
