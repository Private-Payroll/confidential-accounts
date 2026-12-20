/** The unreleased version's key and manifest digests, read from the compiler manifests on disk, and the module that holds them. */
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';

import {
  computeSha256Hex,
  parseZkArtifactManifest,
  ZK_MANIFEST_DIR,
  ZK_MANIFEST_FILE_NAME
} from '@midnightntwrk/midnight-js-utils';

import { operationOfKeyFile } from '../../packages/identity/src/profile/contract-keys.js';
import {
  type CircuitDigests,
  RELEASED_CONTRACTS,
  type ReleasedContract,
  type SlotDigests,
  type UnreleasedDigests
} from '../../packages/identity/src/wallet/released-versions.js';
import { CONTRACT_TABLE } from '../../scripts/contract-sources.mjs';
import { PLUGIN_CIRCUITS } from '../../src/midnight/deferral.js';

/** The repository's root, from this file's own place in it. */
export const ROOT = join(import.meta.dirname, '..', '..');

/** The file the unreleased version's digests are generated into. */
export const UNRELEASED_DIGESTS_FILE = 'packages/identity/src/wallet/unreleased-digests.ts';

const PLUGINS: Readonly<Partial<Record<ReleasedContract, readonly string[]>>> = { account: PLUGIN_CIRCUITS };
const WIDTH = 120;
const HEADER_BYTES = 64;

/** The slot a verifier key fills, read from its header alone. */
function slotOf(file: string, circuit: string): keyof SlotDigests {
  const header = new Uint8Array(HEADER_BYTES);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, HEADER_BYTES, 0);
  } finally {
    closeSync(fd);
  }
  const slot = operationOfKeyFile(circuit, header)?.slots[0]?.slot;
  if (slot === undefined) throw new Error(`${file} names no verifier-key slot the ledger has`);
  return slot;
}

/** One contract's compiled manifest: its digest, and each circuit's verifier digest in the slot its key fills. */
function compiledOf(contract: ReleasedContract): { manifest: string; circuits: [string, SlotDigests][] } {
  const compiled = join(ROOT, CONTRACT_TABLE[contract].compiled);
  const raw = readFileSync(join(compiled, ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME));
  const circuits = [...parseZkArtifactManifest(raw.toString('utf8')).files]
    .flatMap(([path, { hash }]) => {
      const circuit = /^keys\/(.+)\.verifier$/u.exec(path)?.[1];
      return circuit === undefined
        ? []
        : [[circuit, { [slotOf(join(compiled, path), circuit)]: hash }] as [string, SlotDigests]];
    })
    .sort(([a], [b]) => a.localeCompare(b));
  if (circuits.length === 0)
    throw new Error(`${CONTRACT_TABLE[contract].compiled}'s manifest certifies no verifier key`);
  return { manifest: computeSha256Hex(new Uint8Array(raw)), circuits };
}

/** One value for each released contract, worked out by `f`; the type refuses a contract left out. */
const forEachContract = <T>(f: (contract: ReleasedContract) => T) =>
  ({ account: f('account'), vault: f('vault'), registry: f('registry') }) satisfies Record<ReleasedContract, T>;

/** The digests the compiler manifests on disk give the version being built: creation keys, plug-ins and manifests. */
export function unreleasedDigestsOf(): UnreleasedDigests {
  const compiled = forEachContract(compiledOf);
  const creation = (c: ReleasedContract) => compiled[c].circuits.filter(([name]) => !(PLUGINS[c] ?? []).includes(name));
  const added = (c: ReleasedContract) => compiled[c].circuits.filter(([name]) => (PLUGINS[c] ?? []).includes(name));
  return {
    keys: forEachContract((c) => Object.fromEntries(creation(c))),
    plugins: Object.fromEntries(
      RELEASED_CONTRACTS.filter((c) => added(c).length > 0).map((c) => [c, Object.fromEntries(added(c))])
    ),
    manifests: forEachContract((c) => compiled[c].manifest)
  };
}

/** A circuit's slots on one line when the line fits the repository's width, else one slot a line. */
const slotsText = (slots: SlotDigests, indent: string, lead: number): string => {
  const parts = Object.entries(slots).map(([s, d]) => `${s}: '${d}'`);
  const inline = `{ ${parts.join(', ')} }`;
  return lead + inline.length + 1 <= WIDTH
    ? inline
    : `{\n${parts.map((p) => `${indent}  ${p}`).join(',\n')}\n${indent}}`;
};

const circuitsText = (circuits: CircuitDigests, indent: string): string =>
  `{\n${Object.entries(circuits)
    .map(([c, slots]) => `${indent}  ${c}: ${slotsText(slots, `${indent}  `, indent.length + c.length + 4)}`)
    .join(',\n')}\n${indent}}`;

const contractsText = (byContract: Partial<Record<string, CircuitDigests>>): string =>
  Object.keys(byContract).length === 0
    ? '{}'
    : `{\n${Object.entries(byContract)
        .map(([contract, circuits]) => `    ${contract}: ${circuitsText(circuits ?? {}, '    ')}`)
        .join(',\n')}\n  }`;

/**
 * The generated module's text, formatted as the repository formats its source.
 * @param digests what the module holds
 */
export function unreleasedDigestsText(digests: UnreleasedDigests): string {
  const manifests = Object.entries(digests.manifests).map(([c, d]) => `    ${c}: '${d}'`);
  return [
    '// Generated from the compiler manifests; never edited by hand: a changed compile writes it again.',
    "import type { UnreleasedDigests } from './released-versions.js';",
    '',
    'export const UNRELEASED_DIGESTS: UnreleasedDigests = {',
    `  keys: ${contractsText(digests.keys)},`,
    `  plugins: ${contractsText(digests.plugins ?? {})},`,
    `  manifests: {\n${manifests.join(',\n')}\n  }`,
    '};',
    ''
  ].join('\n');
}
