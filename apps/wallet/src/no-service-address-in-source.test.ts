/**
 * No shipping source writes a service's address: the page reaches its service where it was served from, and the
 * wallet reaches it only through the page. Every address the source does write is listed below with what it is.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { productFiles, productRoots } from 'vaults-core/testing/product-files.js';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/* What reaches a page or the service: the scripts and the contracts' tools dial this machine by its address. */
const SHIPPING = productRoots(ROOT).filter((at) => !/^(?:scripts|contracts\/)/u.test(at));
const NOT_SHIPPED = /(\.test\.tsx?|\.test-support\.tsx?|\.fixtures\.ts|\.d\.ts)$|\/testing\//u;

/** Every address the shipping source may write, by file, with what it is. */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  /* An address under a name that never resolves, so a rehearsal reaches nothing. */
  'apps/wallet/src/chain/rehearsal.ts': ['https://rehearsal.invalid/graphql', 'wss://rehearsal.invalid/graphql/ws'],
  /* The public hosts the proving parameters are fetched from. */
  'src/server/proving-parameters.ts': [
    'https://midnight-s3-fileshare-dev-eu-west-1.s3.eu-west-1.amazonaws.com',
    'https://srs.midnight.network'
  ]
};

/** Every address written as a string in `source`, comments left out. */
export const addressesIn = (source: string): string[] => {
  const code = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/.*$/gmu, '$1');
  return [...code.matchAll(/['"`]((?:https?|wss?):\/\/[^'"`\s]*)/gu)].map((m) => m[1]!.replace(/\$\{.*$/u, ''));
};

describe('NO SHIPPING SOURCE NAMES THE ADDRESS OF A SERVICE', () => {
  it('every address written in shipping source is one listed here, and none is a service', () => {
    const found: Record<string, string[]> = {};
    for (const name of productFiles(ROOT, SHIPPING)) {
      if (NOT_SHIPPED.test(name)) continue;
      const written = addressesIn(readFileSync(join(ROOT, name), 'utf8'));
      if (written.length > 0) found[name] = [...new Set(written)].sort();
    }
    /* RED WHEN: shipping source writes an address this list does not name - a service's among them. */
    expect(found).toEqual(Object.fromEntries(Object.entries(ALLOWED).map(([f, a]) => [f, [...a].sort()])));
  });

  it('an address written anywhere in code is found, and one written in a comment is not', () => {
    /* RED WHEN: the scan misses an address a source writes, so a service's address could pass unseen. */
    expect(addressesIn("const SERVICE = 'https://payroll-service.example:8443/api';")).toEqual([
      'https://payroll-service.example:8443/api'
    ]);
    expect(addressesIn('const at = `https://${host}/api`;')).toEqual(['https://']);
    expect(addressesIn('/* https://not-code.example */ // "https://nor-this.example"')).toEqual([]);
  });
});
