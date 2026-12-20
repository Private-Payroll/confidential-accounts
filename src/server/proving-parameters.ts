import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { publishedByMidnight, type PublishedDigest } from '../midnight/proving-parameter-digests.js';
import { parametersNeeded, type ReadSizes, type ServedCircuit, servedCircuits } from './proving-parameters-needed.js';

/** Midnight's published digests, re-exported so the server checks a downloaded file against them. */
export {
  MIDNIGHT_PARAMETER_SHA256,
  publishedByMidnight,
  type PublishedDigest
} from '../midnight/proving-parameter-digests.js';

/** The file name of the public parameters for circuits of size 2^k. */
export const parameterName = (k: number): string => `bls_midnight_2p${k}`;

/** Where the files are fetched from, in order: Midnight's ledger source, then its wallet's store. Neither is trusted. */
export const PARAMETER_SOURCES: readonly string[] = Object.freeze([
  'https://srs.midnight.network',
  'https://midnight-s3-fileshare-dev-eu-west-1.s3.eu-west-1.amazonaws.com'
]);

/** The sources to fetch from; `MIDNIGHT_PARAM_SOURCE`, the variable Midnight's own tools read, replaces the list with one. */
export const parameterSources = (env: NodeJS.ProcessEnv): readonly string[] =>
  env.MIDNIGHT_PARAM_SOURCE ? [env.MIDNIGHT_PARAM_SOURCE.replace(/\/+$/u, '')] : PARAMETER_SOURCES;

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const sha256OfFile = (file: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const h = createHash('sha256');
    createReadStream(file)
      .on('data', (c) => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')));
  });

/** Whether the parameter file at `file` is the genuine one for `name`; checked again only when its size or time changes. */
export function genuineParameterFiles(published: PublishedDigest): (file: string, name: string) => Promise<boolean> {
  const seen = new Map<string, { size: number; mtimeMs: number; genuine: boolean }>();
  return async (file, name) => {
    const want = published(name);
    if (want === undefined) return false;
    let st;
    try {
      st = statSync(file);
    } catch {
      return false;
    }
    const was = seen.get(file);
    if (was && was.size === st.size && was.mtimeMs === st.mtimeMs) return was.genuine;
    const genuine = (await sha256OfFile(file).catch(() => '')) === want;
    seen.set(file, { size: st.size, mtimeMs: st.mtimeMs, genuine });
    return genuine;
  };
}

export interface ParameterOutcome {
  readonly present: readonly string[];
  readonly fetched: readonly { name: string; from: string; bytes: number }[];
  readonly setAside: readonly { from: string; to: string }[];
  readonly missing: readonly { name: string; circuits: readonly string[]; why: string }[];
  readonly unread: readonly string[];
}

export interface EnsureParameters {
  readonly places: { compiled: string; account: string; params: string };
  readonly sources: readonly string[];
  readonly fetch?: (url: string) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  readonly published?: PublishedDigest;
  readonly readSizes?: ReadSizes;
  /** The circuits whose parameters are put in place; those served to a device unless named. */
  readonly circuits?: readonly ServedCircuit[];
}

/**
 * Puts the public parameters the circuits need in place, keeping a file only once checked. Nothing here throws: a
 * server that cannot fetch still starts, and the outcome names the proofs that will fail.
 */
export async function ensureProvingParameters(o: EnsureParameters): Promise<ParameterOutcome> {
  const published = o.published ?? publishedByMidnight;
  const get = o.fetch ?? ((url: string) => fetch(url, { signal: AbortSignal.timeout(120_000) }));
  const genuine = genuineParameterFiles(published);
  const { needs, unread } = await parametersNeeded(o.circuits ?? servedCircuits(o.places), o.readSizes);
  const present: string[] = [];
  const fetched: { name: string; from: string; bytes: number }[] = [];
  const setAside: { from: string; to: string }[] = [];
  const missing: { name: string; circuits: readonly string[]; why: string }[] = [];

  for (const [k, circuits] of needs) {
    const name = parameterName(k);
    const file = join(o.places.params, name);
    if (existsSync(file) && (await genuine(file, name))) {
      present.push(name);
      continue;
    }
    const want = published(name);
    if (want === undefined) {
      missing.push({ name, circuits, why: 'Midnight publishes no digest for a file of that name' });
      continue;
    }
    const tried: string[] = [];
    let got: { from: string; bytes: Uint8Array } | null = null;
    for (const source of o.sources) {
      const url = `${source}/${name}`;
      try {
        const res = await get(url);
        if (!res.ok) {
          tried.push(`${source} answered ${res.status}`);
          continue;
        }
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (sha256Hex(bytes) !== want) {
          tried.push(`${source} sent a file that is not the published one`);
          continue;
        }
        got = { from: source, bytes };
        break;
      } catch (e) {
        tried.push(`the download from ${source} failed (${e instanceof Error ? e.message : String(e)})`);
      }
    }
    if (got === null) {
      missing.push({ name, circuits, why: tried.join('; ') || 'there is nowhere to fetch it from' });
      continue;
    }
    try {
      mkdirSync(o.places.params, { recursive: true });
      if (existsSync(file)) {
        const aside = `${file}.not-genuine-${Date.now()}`;
        renameSync(file, aside);
        setAside.push({ from: file, to: aside });
      }
      const part = `${file}.part-${process.pid}`;
      writeFileSync(part, got.bytes);
      renameSync(part, file);
      fetched.push({ name, from: got.from, bytes: got.bytes.length });
    } catch (e) {
      missing.push({
        name,
        circuits,
        why: `it was fetched and checked but could not be saved in ${o.places.params} (${e instanceof Error ? e.message : String(e)}); that folder must be writable and have space`
      });
    }
  }
  return { present, fetched, setAside, missing, unread };
}

/** The outcome in plain words, one line each, for the server's log. */
export function describeParameters(o: ParameterOutcome): { info: string[]; warn: string[] } {
  const info: string[] = [];
  const warn: string[] = [];
  if (o.present.length) info.push(`proving   public parameters here and checked: ${o.present.join(', ')}`);
  for (const f of o.fetched)
    info.push(
      `proving   fetched ${f.name} (${f.bytes} bytes) from ${f.from}, checked against Midnight's published digest`
    );
  for (const a of o.setAside) {
    warn.push(
      `proving   ${a.from} was not the published file. It was renamed to ${a.to} and replaced with a checked copy; nothing needs doing.`
    );
  }
  for (const m of o.missing) {
    warn.push(
      `proving   ${m.name} is missing or is not the published file, and a checked copy could not be fetched: ${m.why}.`
    );
    warn.push(`          These will fail when a device proves them: ${m.circuits.join(', ')}.`);
    warn.push(
      '          It is fetched again when the server restarts. Let this server reach the source above,' +
        ' or set MIDNIGHT_PARAM_SOURCE to one that serves it, then restart.'
    );
  }
  for (const u of o.unread) {
    warn.push(
      `proving   ${u}. Its public parameters were not checked for, so it may fail when a device proves it;` +
        ' this build is missing or has a damaged compiled circuit.'
    );
  }
  return { info, warn };
}

/** Starts the check without waiting for it; the lines reach the log when it is done, and whatever goes wrong is logged. */
export function startProvingParameters(
  o: EnsureParameters,
  log: { info: (line: string) => void; warn: (line: string) => void } = { info: console.log, warn: console.warn }
): void {
  void ensureProvingParameters(o)
    .then((outcome) => {
      const { info, warn } = describeParameters(outcome);
      for (const line of info) log.info(line);
      for (const line of warn) log.warn(line);
    })
    .catch((e: unknown) =>
      log.warn(
        `proving   the check of the public parameters stopped part way (${e instanceof Error ? e.message : String(e)}).` +
          ' Proofs whose parameters are not already here will fail on a device; restart the server to try again.'
      )
    );
}
