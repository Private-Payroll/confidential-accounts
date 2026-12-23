/** Every reader builds the indexer's public data provider from one options object, through `publicDataProviderAt` or written
 * out, with nothing cast to fit; the positional form is deprecated. Read as text: what is checked is the call. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { productFiles } from 'vaults-core/testing/product-files.js';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/\/\/[^\n]*/gu, '');

/** Each call of the provider whose first argument is not the options object. */
const positionalCalls = (text: string): string[] =>
  [...withoutComments(text).matchAll(/indexerPublicDataProvider\(\s*([^{\s)][^)]*)\)/gu)].map((m) => m[0]);

describe('the indexer is read in the form Midnight.js takes', () => {
  it('no file calls the public data provider with two arguments', () => {
    const found = productFiles(ROOT)
      .filter((f) => !/\.test\.tsx?$/u.test(f))
      .flatMap((f) => positionalCalls(readFileSync(join(ROOT, f), 'utf8')).map((c) => `${f}: ${c}`));
    /* RED WHEN a reader goes back to the positional form, which Midnight.js marks deprecated. */
    expect(found).toEqual([]);
    /* RED WHEN the census cannot see the form it is looking for, so it would pass on anything. */
    expect(positionalCalls('const p = indexerPublicDataProvider(url, ws);')).toHaveLength(1);
    expect(positionalCalls('const p = indexerPublicDataProvider({ queryURL: url, subscriptionURL: ws });')).toEqual([]);
  });

  it("the service reads a vault's account through the one builder, with nothing cast", () => {
    const routes = withoutComments(readFileSync(join(ROOT, 'src/server/records-and-chain-routes.ts'), 'utf8'));
    /* RED WHEN the server builds its own provider again, or casts it to fit the vault reader. */
    expect(routes).toContain('vaultAccountFromTheIndexer(await publicDataProviderAt(startup.deployment))');
    expect(routes).not.toContain('indexerPublicDataProvider');
    const providers = withoutComments(readFileSync(join(ROOT, 'packages/core/src/midnight/providers.ts'), 'utf8'));
    expect(providers).toContain(
      'indexerPublicDataProvider({ queryURL: indexer.indexerUrl, subscriptionURL: indexer.indexerWsUrl })'
    );
    expect(providers).toContain('publicDataProviderAt(b.config)');
    /* RED WHEN the service's chain reads build a provider of their own beside the one builder. */
    const chain = withoutComments(readFileSync(join(ROOT, 'src/server/vault-chain.ts'), 'utf8'));
    expect(chain).toContain('publicDataProviderAt({ indexerUrl: indexer.url, indexerWsUrl: indexer.wsUrl })');
    expect(chain).not.toContain('indexerPublicDataProvider');
  });
});
