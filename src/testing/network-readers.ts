/** The scans that find a second reader of the network: of the environment, of a fallback name, of a typed endpoint. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { NETWORK_IDS } from 'vaults-core/core/networks.js';
import { productFiles } from 'vaults-core/testing/product-files.js';

/** File path to source, comments already blanked. */
export type Sources = ReadonlyMap<string, string>;

/** The one module allowed to ask the environment what network this is. */
export const THE_ONE_READER = join('src', 'network-setting.ts');

/** Pins the record against values read off a chain, so it writes the urls out. */
const THE_PIN = join('packages', 'core', 'src', 'midnight', 'network.test.ts');

/** Names a network where a fallback would sit; address-shape reports the network an address is for, `mainnet` when it has no segment. */
const MAY_NAME_A_NETWORK: ReadonlySet<string> = new Set([
  THE_ONE_READER,
  THE_PIN,
  join('packages', 'core', 'src', 'core', 'networks.ts'),
  join('packages', 'identity', 'src', 'wallet', 'address-shape.ts')
]);

const WAYS_TO_READ_THE_ENVIRONMENT = [
  /process\s*\.\s*env\s*\.\s*MIDNIGHT_NETWORK_ID/,
  /import\s*\.\s*meta\s*\.\s*env\s*\.\s*MIDNIGHT_NETWORK_ID/,
  /\[\s*['"`]MIDNIGHT_NETWORK_ID['"`]\s*\]/,
  /\b(?:env|settings|settingsFrom\([^)]*\))\s*\.\s*MIDNIGHT_NETWORK_ID/,
  /\{[^{}]*\bMIDNIGHT_NETWORK_ID\b[^{}]*\}\s*=\s*(?:settings|process)/
];

const FALLS_BACK_TO_A_NETWORK = new RegExp(`(?:\\?\\?|\\|\\|)\\s*['"\`](?:${NETWORK_IDS.join('|')})['"\`]`);

/** A host that serves one network; `srs.midnight.network` is not one, it publishes setup material common to all. */
const A_MIDNIGHT_HOST = /shielded\.tools|(?<!srs)\.midnight\.network|blockfrost\.io/;

const AN_ENDPOINT_OVERRIDE = /process\s*\.\s*env\s*\.\s*MIDNIGHT_(?:NODE|INDEXER)[A-Z_]*URL/;

/** The files, sorted, that read the network id from the environment, the one reader aside. */
export const readsTheEnvironment = (sources: Sources): string[] =>
  [...sources]
    .filter(([f, c]) => f !== THE_ONE_READER && WAYS_TO_READ_THE_ENVIRONMENT.some((w) => w.test(c)))
    .map(([f]) => f)
    .sort();

/** The files, sorted, that write `?? '<a network>'` or `|| '<a network>'`. */
export const fallsBackToANetwork = (sources: Sources): string[] =>
  [...sources]
    .filter(([f, c]) => !MAY_NAME_A_NETWORK.has(f) && FALLS_BACK_TO_A_NETWORK.test(c))
    .map(([f]) => f)
    .sort();

/** The files, sorted, that write a host serving one network. */
export const writesAnEndpoint = (sources: Sources): string[] =>
  [...sources]
    .filter(([f, c]) => f !== THE_PIN && A_MIDNIGHT_HOST.test(c))
    .map(([f]) => f)
    .sort();

/** The files, sorted, that let the environment answer ahead of the record for a node or indexer url. */
export const overridesAnEndpoint = (sources: Sources): string[] =>
  [...sources]
    .filter(([, c]) => AN_ENDPOINT_OVERRIDE.test(c))
    .map(([f]) => f)
    .sort();

const SOURCE_EXT = /\.(ts|tsx|mjs|cjs|js|jsx|yml|yaml)$/;

/**
 * Source with comments blanked and newlines kept; a `//` inside a string is no comment, so `https://` urls survive.
 * Template literals read as plain strings.
 */
export function codeOf(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    const d = src[i + 1];
    if (c === '"' || c === "'" || c === '`') {
      out += c;
      i++;
      while (i < src.length) {
        const s = src[i]!;
        out += s;
        i++;
        if (s === '\\') {
          if (i < src.length) {
            out += src[i];
            i++;
          }
          continue;
        }
        if (s === c) break;
        if (s === '\n' && c !== '`') break; // an unterminated string ends at its line
      }
      continue;
    }
    if (c === '/' && d === '/') {
      while (i < src.length && src[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }
    if (c === '/' && d === '*') {
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += '  ';
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/** Every source file under `dirs` (relative to `root`), comments blanked; `.` reads only its own level. */
export const sourcesIn = (root: string, dirs: readonly string[]): Sources => {
  const own = dirs.includes('.') ? readdirSync(root).filter((name) => SOURCE_EXT.test(name)) : [];
  const under = productFiles(
    root,
    dirs.filter((d) => d !== '.'),
    SOURCE_EXT
  );
  return new Map([...own, ...under].sort().map((f) => [f, codeOf(readFileSync(join(root, f), 'utf8'))]));
};
