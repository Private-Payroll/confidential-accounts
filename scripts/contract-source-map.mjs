#!/usr/bin/env node
/*
 * Holds a compiled contract's source map to the files a checkout has: the compiler's own library entries are dropped
 * with their mappings, any other source missing on disk is refused, and the manifest is kept certifying the map.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME } from '@midnightntwrk/midnight-js-utils';
import { SourceMapConsumer, SourceMapGenerator } from 'source-map-js';

export const MAP = 'contract/index.js.map';
/** The folder a map names the compiler's own library files under; no checkout holds them. */
const LIBRARY = 'compiler/';

/**
 * The file a map's source names, resolved through the map's sourceRoot from the map's own folder.
 * @param {string} mapPath
 * @param {string | undefined} sourceRoot
 * @param {string} source
 * @returns {string}
 */
export const sourceFile = (mapPath, sourceRoot, source) => resolve(dirname(mapPath), sourceRoot ?? '', source);

/** The compiler's library entries a map names, which the step drops; throws when another source resolves to no file. */
function librarySources(mapPath, map) {
  const onDisk = (s) => existsSync(sourceFile(mapPath, map.sourceRoot, s));
  const library = map.sources.filter((s) => s.startsWith(LIBRARY) && !onDisk(s));
  const missing = map.sources.filter((s) => !library.includes(s) && !onDisk(s));
  if (missing.length > 0) throw new Error(`${mapPath} names ${missing.join(', ')}, which resolve to no file`);
  if (library.length === map.sources.length) throw new Error(`${mapPath} names no file of the contract`);
  return library;
}

/**
 * The map without the named sources: code that mapped into one maps to no source; the rest is kept as written.
 * @param {string} text the map's JSON
 * @param {readonly string[]} drop
 * @returns {string}
 */
export function withoutSources(text, drop) {
  const map = JSON.parse(text);
  const kept = new SourceMapGenerator({ file: map.file, sourceRoot: map.sourceRoot });
  // Read with no root, so each mapping names its source exactly as the map lists it.
  new SourceMapConsumer({ ...map, sourceRoot: '' }).eachMapping((m) => {
    const generated = { line: m.generatedLine, column: m.generatedColumn };
    if (m.source === null || drop.includes(m.source)) kept.addMapping({ generated });
    else kept.addMapping({ generated, source: m.source, original: { line: m.originalLine, column: m.originalColumn } });
  });
  return `${JSON.stringify(kept.toJSON(), null, 2)}\n`;
}

/** The compiler's manifest with the map's entry set to the map's bytes, or null when it already certifies them. */
function manifestWithMap(text, bytes) {
  const manifest = JSON.parse(text);
  const [folder, file] = MAP.split('/');
  const entry = { type: 'file', size: bytes.length, hash: createHash('sha256').update(bytes).digest('hex') };
  const now = manifest[folder][file];
  if (now?.size === entry.size && now?.hash === entry.hash) return null;
  manifest[folder][file] = entry;
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Drops the library entries from a compiled folder's map, then makes its manifest certify the map as it is on disk,
 * so a run stopped between the two writes is finished by the next.
 * @param {string} folder the compiled folder
 * @returns {string[]} the sources dropped
 */
export function holdMapToCheckout(folder) {
  const mapPath = join(folder, MAP);
  const text = readFileSync(mapPath, 'utf8');
  const drop = librarySources(mapPath, JSON.parse(text));
  if (drop.length > 0) writeFileSync(mapPath, withoutSources(text, drop));
  const manifestPath = join(folder, ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME);
  const manifest = manifestWithMap(readFileSync(manifestPath, 'utf8'), readFileSync(mapPath));
  if (manifest !== null) writeFileSync(manifestPath, manifest);
  return drop;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const folders = process.argv.slice(2);
  if (folders.length === 0) {
    console.error('usage: node scripts/contract-source-map.mjs <compiled folder> ...');
    process.exit(2);
  }
  for (const f of folders) {
    const dropped = holdMapToCheckout(f);
    console.log(
      `  ${f}: ${dropped.length ? `the map no longer names ${dropped.join(', ')}` : 'the map names only files on disk'}`
    );
  }
}
