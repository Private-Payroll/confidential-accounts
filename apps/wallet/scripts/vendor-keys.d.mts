/* Types for the vendoring script, which is plain JavaScript because it runs under Node before anything is built, so the
 * code that imports it typechecks rather than falling back to `any`. */

/** Refuses (returns 1) when the keys folder is missing, naming it and what restores it; never creates it. Returns 0 when it is there. */
export declare function keysFolderOrRefuse(input: {
  keysDir: string;
  repoRoot: string;
  log?: (line: string) => void;
}): number;

/** The closing line of a run, naming the manifest path it was given relative to the repository's root. */
export declare function wroteLine(input: { repoRoot: string; manifestPath: string; pins: number }): string;
