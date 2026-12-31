/* Types for this plain-JavaScript module, which runs under Node before anything is built. */

export declare function staleKeysOf(input: {
  keysDir: string;
  folders: readonly string[];
  expected: readonly string[];
}): string[];

export declare function pruneStale(input: {
  keysDir: string;
  stale: readonly string[];
  graveyard: string;
  stamp: string;
}): void;

export declare function pruneOrRefuse(input: {
  keysDir: string;
  folders: readonly string[];
  expected: readonly string[];
  prune: boolean;
  graveyard: string;
  stamp: string;
  /** The command the refusal tells the reader to run. */
  command: string;
  /** How much of this run was refused: with any, nothing is offered or moved. */
  refused?: number;
  log?: (line: string) => void;
}): number;
