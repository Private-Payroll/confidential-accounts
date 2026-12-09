/** Every contract compiled here: built by the pinned compiler, no checkpoint in any call, and a map naming its own files. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseZkArtifactManifest,
  verifyZkArtifactIntegrity,
  ZK_MANIFEST_DIR,
  ZK_MANIFEST_FILE_NAME
} from '@midnightntwrk/midnight-js-utils';
import { describe, expect, it } from 'vitest';

import { COMPACTC_REPORTS } from '../../.github/checks/toolchain.mjs';
import { MAP, sourceFile } from '../../scripts/contract-source-map.mjs';
import { CONTRACT_TABLE, contractSources } from '../../scripts/contract-sources.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// The compiler writes a checkpoint as the op 'ckpt' in a ledger query and as the impact 0xff in the circuit.
const CKPT_IN_A_QUERY = /queryLedgerState\(context,\s*partialProofData,\s*\[[^;]*'ckpt'/u;
const CKPT_IMPACT = '0xff';
const MINTER = 'contracts/probe-out4/mint-64';
const FIXTURES = 'contracts/fixtures/ledger-limit';

type Zkir = { readonly instructions: readonly { readonly op: string; readonly inputs?: readonly string[] }[] };
type Info = { 'compiler-version'?: string; circuits?: { name: string; proof?: boolean }[] };
/** A compiled folder and the files it is compiled from, its main file first. */
type Compiled = { readonly at: string; readonly sources: readonly string[] };

const COMPILED: readonly Compiled[] = [
  ...Object.values(CONTRACT_TABLE).map((c) => ({ at: c.compiled, sources: contractSources(ROOT, c.source) })),
  { at: MINTER, sources: [`${MINTER}/source.compact`] }
];
/** The ledger-limit fixtures keep only contract-info.json and index.js: no map and no circuits to read. */
const FIXTURE_DIRS = readdirSync(join(ROOT, FIXTURES)).map((d) => `${FIXTURES}/${d}`);

const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8');
const infoOf = (rel: string): Info => JSON.parse(read(rel));
const zkirOf = (c: Compiled): string[] =>
  existsSync(join(ROOT, c.at, 'zkir'))
    ? readdirSync(join(ROOT, c.at, 'zkir'))
        .filter((f) => f.endsWith('.zkir'))
        .map((f) => `${c.at}/zkir/${f}`)
    : [];
const checkpointInJs = (js: string): boolean => CKPT_IN_A_QUERY.test(js);
function checkpointInZkir(text: string): boolean {
  const zkir: Zkir = JSON.parse(text);
  return zkir.instructions.some((i) => i.op === 'impact' && i.inputs?.[0] === CKPT_IMPACT);
}

describe('what the pinned compiler built here', () => {
  it('built every compiled contract and fixture, with a circuit for each circuit that is proved', () => {
    expect(FIXTURE_DIRS.length).toBeGreaterThan(0);
    const infos = [
      ...COMPILED.map((c) => `${c.at}/${ZK_MANIFEST_DIR}/contract-info.json`),
      ...FIXTURE_DIRS.map((d) => `${d}/contract-info.json`)
    ];
    // RED WHEN: a compiled contract or fixture is left as an older compiler built it.
    expect(infos.filter((f) => infoOf(f)['compiler-version'] !== COMPACTC_REPORTS)).toEqual([]);
    const missing = COMPILED.flatMap((c) =>
      (infoOf(`${c.at}/${ZK_MANIFEST_DIR}/contract-info.json`).circuits ?? [])
        .filter((k) => k.proof === true && !existsSync(join(ROOT, c.at, 'zkir', `${k.name}.zkir`)))
        .map((k) => `${c.at}: ${k.name}`)
    );
    // RED WHEN: a proved circuit has no circuit file, so a checkpoint in it would go unread.
    expect(missing).toEqual([]);
  });

  it('reads a checkpoint in the forms the compiler writes it', () => {
    const vault = CONTRACT_TABLE.vault.compiled;
    const js = read(`${vault}/contract/index.js`);
    const zkir: Zkir = JSON.parse(read(`${vault}/zkir/payout.zkir`));
    const zkirWithOne = {
      ...zkir,
      instructions: [...zkir.instructions, { op: 'impact', guard: '0x01', inputs: [CKPT_IMPACT] }]
    };
    const jsWithOne = js.replace(/queryLedgerState\(context,\s*partialProofData,\s*\[/u, "$& 'ckpt',");
    expect(jsWithOne).not.toBe(js);
    // RED WHEN: a checkpoint the compiler emits is not recognised, so the test below passes over it.
    expect(checkpointInJs(jsWithOne)).toBe(true);
    expect(checkpointInZkir(JSON.stringify(zkirWithOne))).toBe(true);
  });

  it('holds no checkpoint, so no call splits its effects between the guaranteed and fallible sections', () => {
    const js = [...COMPILED.map((c) => `${c.at}/contract/index.js`), ...FIXTURE_DIRS.map((d) => `${d}/index.js`)];
    const found = [
      ...js.filter((f) => checkpointInJs(read(f))),
      ...COMPILED.flatMap(zkirOf).filter((z) => checkpointInZkir(read(z)))
    ];
    // RED WHEN: any compiled contract carries a checkpoint op in its code or its circuit.
    expect(found).toEqual([]);
  });

  it('maps each contract to its own files, and its manifest certifies the map', () => {
    for (const c of COMPILED) {
      const mapPath = join(ROOT, c.at, MAP);
      const map: { sourceRoot?: string; sources: string[] } = JSON.parse(readFileSync(mapPath, 'utf8'));
      const named = map.sources.map((s) => relative(ROOT, sourceFile(mapPath, map.sourceRoot, s)));
      // RED WHEN: a map names a file the contract is not compiled from, such as the compiler's library, or names none.
      expect(named, c.at).toContain(c.sources[0]);
      expect(
        named.filter((f) => !c.sources.includes(f)),
        c.at
      ).toEqual([]);
      const manifest = parseZkArtifactManifest(
        readFileSync(join(ROOT, c.at, ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME), 'utf8')
      );
      // RED WHEN: a map was rewritten and its manifest still carries the old bytes.
      verifyZkArtifactIntegrity({ manifest, relativePath: MAP, bytes: readFileSync(mapPath), mode: 'require' });
    }
  });
});
