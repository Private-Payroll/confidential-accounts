/* Types for this plain-JavaScript module, which runs under Node before anything is built. */
import type { contractFilesServed } from './vendor-contract-keys.mjs';

export declare const CONVERTER: 'converter';
export declare const CONVERTER_CIRCUITS: readonly ('wrap' | 'redeem')[];

export declare function converterSource(network?: string): {
  /** The folder its package carries them in, from the repository's root. */
  readonly compiled: string;
  /** The SHA-256, hex, of the manifest its library pins. */
  readonly pinned: string;
} | null;

export declare function converterFiles(network?: string): ReturnType<typeof contractFilesServed>;

export declare function vendorConverterKeys(given: {
  /** The folder of keys to write into, which need not be there. */
  readonly keysDir: string;
  readonly network?: string;
  /** Where the files lie and the hash they are held to; the package's own, unless named. */
  readonly source?: ReturnType<typeof converterSource>;
  readonly log?: (line: string) => void;
}): Promise<number>;
