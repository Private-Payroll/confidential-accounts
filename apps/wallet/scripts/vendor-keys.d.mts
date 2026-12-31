/* Types for this plain-JavaScript module, which runs under Node before anything is built. */

export interface MissingKeys {
  readonly network: readonly string[];
  readonly contract: readonly string[];
}

export declare function missingKeys(
  keysDir?: string,
  sizesOf?: () => Promise<{ readonly sizes: readonly number[] }>
): Promise<MissingKeys>;

export declare function missingKeysSaid(missing: MissingKeys): string[];

export declare function vendorKeys(
  args: readonly string[],
  at?: {
    readonly keysDir?: string;
    readonly graveyard?: string;
    readonly sizesOf?: () => Promise<{ readonly sizes: readonly number[] }>;
  }
): Promise<number>;
