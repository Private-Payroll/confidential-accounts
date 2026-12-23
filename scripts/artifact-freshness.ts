/** Refuses a test run against a compiled contract older than its source. It never recompiles: whoever runs the suite may not be allowed to. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

import { CONTRACT_TABLE, contractSources } from 'vaults-contracts/contract-sources';

import { codeHash } from './contract-version.mjs';

/** A contract source, the module the tests import, and the command that makes one from the other. */
export type ArtifactPair = {
  /** Path from the root to the contract's main `.compact`; the files it brings in are read off it and checked with it. */
  readonly source: string;
  /** Path from the root to the generated module the tests import. */
  readonly artifact: string;
  /** The command of this repository that makes the artifact again. */
  readonly door: string;
};

/** Every contract of the table: loading one can load another, so a check of one alone would pass a stale other. */
export const CONTRACT_ARTIFACTS: readonly ArtifactPair[] = Object.values(CONTRACT_TABLE).map((c) => ({
  source: c.source,
  artifact: `${c.compiled}/contract/index.js`,
  door: 'npm run compact:fast'
}));

export type RefusalKind =
  // The source, or a file it brings in, changed after the artifact.
  | 'stale'
  // The artifact has never been built, or was deleted.
  | 'artifact-missing'
  // The table names a source that is not on disk, which no command fixes.
  | 'source-missing';

export type Refusal = {
  readonly kind: RefusalKind;
  readonly pair: ArtifactPair;
  /** Milliseconds, as read off the filesystem; `null` when the file is not there. */
  readonly sourceMs: number | null;
  readonly artifactMs: number | null;
};

const mtimeMsOf = (path: string): number | null => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
};

const under = (root: string, path: string): string => (isAbsolute(path) ? path : join(root, path));

/** Every pair that stops the suite, in table order.
 * @throws when there is no pair to check, since a check over nothing cannot fail */
export function findRefusals(root: string, pairs: readonly ArtifactPair[]): Refusal[] {
  if (pairs.length === 0) {
    throw new Error(
      'artifact-freshness: asked to check ZERO source/artifact pairs. A check over ' +
        'nothing cannot fail, so this is an error rather than a pass. Something has ' +
        'emptied CONTRACT_ARTIFACTS.'
    );
  }

  const refusals: Refusal[] = [];
  for (const pair of pairs) {
    const artifactMs = mtimeMsOf(under(root, pair.artifact));
    if (mtimeMsOf(under(root, pair.source)) === null) {
      refusals.push({ kind: 'source-missing', pair, sourceMs: null, artifactMs });
      continue;
    }
    // The newest of the main file and every file it brings in.
    const files: string[] = contractSources(root, pair.source);
    const sourceMs = Math.max(...files.map((f) => mtimeMsOf(under(root, f)) ?? 0));
    if (artifactMs === null) {
      refusals.push({ kind: 'artifact-missing', pair, sourceMs, artifactMs });
      continue;
    }
    // Judged by the compile's own record of its code where there is one, so a file only saved again is current; else by save time,
    // strictly newer, since a filesystem with coarse times gives an untouched pair equal ones.
    const record = join(dirname(dirname(under(root, pair.artifact))), '.version');
    const recorded: { sources?: Record<string, string> } = existsSync(record)
      ? JSON.parse(readFileSync(record, 'utf8'))
      : {};
    const want = recorded.sources;
    if (want?.[pair.source] !== undefined) {
      if (files.some((f) => codeHash(under(root, f)) !== want[f]))
        refusals.push({ kind: 'stale', pair, sourceMs, artifactMs });
      continue;
    }
    if (sourceMs > artifactMs) {
      refusals.push({ kind: 'stale', pair, sourceMs, artifactMs });
    }
  }
  return refusals;
}

/** The time in the project's one time zone. */
const ist = (ms: number | null): string =>
  ms === null
    ? 'NOT ON DISK'
    : new Date(ms).toLocaleString('en-GB', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }) + ' IST';

const pad = (s: string, n: number): string => (s.length >= n ? s : s + ' '.repeat(n - s.length));

/** What a person reads when the suite stops: each file, the two times compared, and the command to run. */
export function refusalText(refusals: readonly Refusal[]): string {
  const out: string[] = [];
  out.push('');
  out.push('  THE SUITE DID NOT RUN.');
  out.push('');
  out.push('  A test run against the wrong artefact is not a weaker signal, it is a FALSE');
  out.push('  one, for either contract and for every test that loads it.');
  out.push('');

  const doors: string[] = [];
  for (const r of refusals) {
    const width = Math.max(r.pair.source.length, r.pair.artifact.length) + 2;
    if (r.kind === 'source-missing') {
      out.push(`  ${r.pair.source}`);
      out.push("      is named in this guard's own table and is not on disk. The guard cannot");
      out.push('      answer the question it exists to answer, so it refuses rather than');
      out.push('      passing a pair it could not read.');
      out.push('');
      out.push('      NO DOOR RESOLVES THIS. A source was renamed or removed and');
      out.push('      scripts/artifact-freshness.ts was not changed in the same turn.');
      out.push('');
      continue;
    }
    if (r.kind === 'artifact-missing') {
      out.push(`  ${r.pair.source} has never been compiled here.`);
      out.push('');
      out.push(`      source    ${pad(r.pair.source, width)}${ist(r.sourceMs)}`);
      out.push(`      artifact  ${pad(r.pair.artifact, width)}NOT BUILT`);
      out.push('');
      doors.push(r.pair.door);
      continue;
    }
    out.push(`  ${r.pair.source}, or a file it brings in, was edited after the artifact the tests import was built.`);
    out.push('');
    out.push(`      source    ${pad(r.pair.source, width)}${ist(r.sourceMs)}`);
    out.push(`      artifact  ${pad(r.pair.artifact, width)}${ist(r.artifactMs)}`);
    out.push('');
    doors.push(r.pair.door);
  }

  const unique = doors.filter((d, i) => doors.indexOf(d) === i);
  if (unique.length > 0) {
    const list = unique.length === 1 ? unique[0] : unique.slice(0, -1).join(', ') + ' and ' + unique[unique.length - 1];
    out.push(`  Run ${list}, then run this again.`);
    out.push('');
  }
  return out.join('\n');
}

/** Throws the refusal when any pair is stale or missing. */
export function assertArtifactsFresh(root: string, pairs: readonly ArtifactPair[] = CONTRACT_ARTIFACTS): void {
  const refusals = findRefusals(root, pairs);
  if (refusals.length > 0) {
    throw new Error(refusalText(refusals));
  }
}
