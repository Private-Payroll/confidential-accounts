/* Types for this plain-JavaScript module, which runs under Node before anything is built. */

/** The SHA-256, hex, of some bytes. */
export declare function sha256(bytes: Uint8Array | string): string;

export interface AccountFile {
  /** Where the wallet serves it, under its keys folder. */
  readonly served: string;
  /** Where the compile wrote it, from the repository's root. */
  readonly built: string;
  readonly circuit: string;
}

export declare function accountFilesOf(
  circuits: readonly string[],
  folder: string,
  compiled?: string,
  verifierOnly?: boolean
): AccountFile[];

export declare function vendorAccountKeys(input: {
  repoRoot: string;
  keysDir: string;
  circuits: readonly string[];
  folder: string;
  expectedVk: Readonly<Record<string, string>> | undefined;
  artefacts: Record<string, { bytes: number; sha256: string }>;
  repin?: boolean;
  log?: (line: string) => void;
  /** The folder under contracts/ the compile wrote: `managed` (the default), `managed-vault` or `managed-registry`. */
  compiled?: string;
  /** Copy the verifier key alone. */
  verifierOnly?: boolean;
  /** Take keys that changed since they were pinned: this build's, while its version is not released. */
  followsTheCompile?: boolean;
}): number;

/** Copies the registry's proved circuits from its own compile, or refuses by name when it is not compiled. */
export declare function vendorRegistryKeys(input: {
  repoRoot: string;
  keysDir: string;
  circuits: readonly string[];
  folder: string;
  artefacts: Record<string, { bytes: number; sha256: string }>;
  repin?: boolean;
  log?: (line: string) => void;
  followsTheCompile?: boolean;
}): Promise<{ refused: number; walked: boolean }>;

/** Every file of this build's contracts the wallet serves, with where the compile wrote it. */
export declare function contractFilesServed(input: {
  account: readonly string[];
  vaultProved: readonly string[];
  vaultDeployed: readonly string[];
  registry: readonly string[];
  folders: { account: string; vault: string; registry: string };
}): AccountFile[];

/** Whether keys that changed since they were pinned are taken: only while the newest version is unreleased and pins this compile. */
export declare function keysFollowTheCompile(input: {
  released: readonly { readonly version: number; readonly manifests?: Readonly<Record<string, string>> }[];
  unreleased: number | undefined;
  contract: string;
  manifest: string | null;
}): boolean;

/** The SHA-256 of the manifest a contract's compile wrote under contracts/`compiled`, or null when it wrote none. */
export declare function compiledManifestOf(repoRoot: string, compiled: string): string | null;
