/** The compile's source-map step: what it drops, what it refuses, and the manifest it keeps true. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseZkArtifactManifest,
  verifyZkArtifactIntegrity,
  ZK_MANIFEST_DIR,
  ZK_MANIFEST_FILE_NAME
} from '@midnightntwrk/midnight-js-utils';
import { type RawSourceMap, SourceMapConsumer, SourceMapGenerator } from 'source-map-js';
import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { holdMapToCheckout, MAP, withoutSources } from './contract-source-map.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LIBRARY = 'compiler/standard-library.compact';
const MANIFEST = join(ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME);

/** A map shaped as the compiler writes one: code from a contract file, then the library, then the file again. */
function compilerShaped(): string {
  const map = new SourceMapGenerator({ file: 'index.js', sourceRoot: '../../src/' });
  map.addMapping({ generated: { line: 1, column: 0 }, source: 'Main.compact', original: { line: 1, column: 0 } });
  map.addMapping({ generated: { line: 1, column: 5 }, source: LIBRARY, original: { line: 3, column: 0 } });
  map.addMapping({ generated: { line: 1, column: 9 }, source: 'Main.compact', original: { line: 2, column: 0 } });
  return JSON.stringify(map.toJSON());
}

describe('the source-map step', () => {
  it('drops a library source, maps its code to no file, and keeps every other mapping', () => {
    const kept: RawSourceMap = JSON.parse(withoutSources(compilerShaped(), [LIBRARY]));
    const read = new SourceMapConsumer(kept);
    // RED WHEN: the library stays in the list, or its code is credited to the contract file before it.
    expect(read.sources).toEqual(['../../src/Main.compact']);
    expect(read.originalPositionFor({ line: 1, column: 5 }).source).toBeNull();
    // RED WHEN: a mapping into a contract file is lost or moved.
    expect(read.originalPositionFor({ line: 1, column: 9 })).toMatchObject({
      source: '../../src/Main.compact',
      line: 2
    });
  });
});

describe('the step on a compiled folder', () => {
  let dir = '';
  let out = '';
  let sources: string[] = [];
  const setSources = (list: string[]): void => {
    const map: RawSourceMap = JSON.parse(readFileSync(join(out, MAP), 'utf8'));
    writeFileSync(join(out, MAP), JSON.stringify({ ...map, sources: list }));
  };
  const certified = (): void => {
    const manifest = parseZkArtifactManifest(readFileSync(join(out, MANIFEST), 'utf8'));
    verifyZkArtifactIntegrity({ manifest, relativePath: MAP, bytes: readFileSync(join(out, MAP)), mode: 'require' });
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'contract-source-map-'));
    const from = join(ROOT, CONTRACT_TABLE.registry.compiled);
    out = join(dir, 'contracts', 'compiled');
    cpSync(join(ROOT, 'contracts', 'src'), join(dir, 'contracts', 'src'), { recursive: true });
    cpSync(join(from, ZK_MANIFEST_DIR), join(out, ZK_MANIFEST_DIR), { recursive: true });
    cpSync(join(from, 'contract'), join(out, 'contract'), { recursive: true });
    const map: RawSourceMap = JSON.parse(readFileSync(join(out, MAP), 'utf8'));
    sources = map.sources;
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('drops a library entry, and the manifest still certifies the map', () => {
    setSources([...sources, LIBRARY]);
    // RED WHEN: the compiler's library entry is left in the map.
    expect(holdMapToCheckout(out)).toEqual([LIBRARY]);
    const after: RawSourceMap = JSON.parse(readFileSync(join(out, MAP), 'utf8'));
    expect(after.sources).toEqual(sources);
    // RED WHEN: the manifest keeps the old map's size or hash, so Midnight.js refuses the map it certifies.
    expect(certified).not.toThrow();
  });

  it('refuses, by name, a contract file it cannot find, and a map that names no contract file', () => {
    setSources([...sources, 'modules/Gone.compact']);
    // RED WHEN: a contract file missing from the checkout is dropped as if it were the compiler's library.
    expect(() => holdMapToCheckout(out)).toThrow(/modules\/Gone\.compact, which resolve to no file/u);
    setSources([LIBRARY]);
    // RED WHEN: a map left with no source passes.
    expect(() => holdMapToCheckout(out)).toThrow(/names no file of the contract/u);
  });

  it('finishes on a rerun a manifest the last run left stale', () => {
    const compiled = readFileSync(join(out, MANIFEST));
    setSources([...sources, LIBRARY]);
    holdMapToCheckout(out);
    writeFileSync(join(out, MANIFEST), compiled);
    // RED WHEN: a rerun that finds nothing to drop leaves the manifest certifying a map no longer on disk.
    expect(holdMapToCheckout(out)).toEqual([]);
    expect(certified).not.toThrow();
  });
});
