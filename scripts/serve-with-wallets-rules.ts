/** What the script that serves the product able to write refuses before it brings a wallet up; this file brings nothing up. */
import { shownAddressesIn } from 'vaults-core/core/networks.js';
import { PAIR_NETWORK } from 'vaults-core/midnight/network.js';

import type { ParameterOutcome } from '../src/server/proving-parameters.js';
import { pageStartsFor } from './serve-rules.js';

/** The one network this script serves: the one both products are compiled for. */
export const SERVED_NETWORK: string = PAIR_NETWORK;

/** Settings the development script declares that are left behind: every company made here has an address a chain assigned. */
export const POSTURE_NOT_CARRIED: readonly string[] = ['ALLOW_SIMULATED_COMPANY_ADDRESS'];

/** What the served product and its two pages cannot run without. */
export const POSTURE_REQUIRED: readonly string[] = ['APP_ORIGIN', 'WALLET_ORIGIN', 'VITE_WALLET_ORIGIN'];

/**
 * The development posture, read off the development script's own command line, so each origin is declared once.
 * Only the leading `NAME=VALUE` assignments count, and a name assigned nothing does not count as set.
 */
export function postureFrom(devScript: string): Record<string, string> {
  const lead = /^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/.exec(devScript)?.[0] ?? '';
  const out: Record<string, string> = {};
  for (const a of lead.split(/\s+/).filter(Boolean)) {
    const eq = a.indexOf('=');
    const name = a.slice(0, eq);
    const value = a.slice(eq + 1);
    if (value.length === 0) continue;
    if (POSTURE_NOT_CARRIED.includes(name)) continue;
    out[name] = value;
  }
  return out;
}

/** What has to be on this machine before anything is served; no company's wallet and no key to any contract is among it. */
export interface ServedPreconditions {
  /** The compiled contract with its proving and verifier keys. */
  readonly compiledContract: boolean;
  /** A proof server this machine can reach. */
  readonly proofServer: boolean;
  /** A wallet holding NIGHT, generating DUST, whose seed this machine has. */
  readonly fundedSeed: boolean;
}

/* In the order the work of arranging them happens, which is the order a refusal lists them in. */
const WHAT_IS_MISSING: readonly (readonly [keyof ServedPreconditions, string])[] = [
  ['compiledContract', 'the compiled contract and its proving keys are not on this machine'],
  ['proofServer', 'no proof server is reachable, and the wallet that pays proves each fee'],
  [
    'fundedSeed',
    'this machine holds no funded wallet to pay network fees with. It needs NIGHT that has been generating DUST ' +
      'long enough to have some'
  ]
];

/** Whether two seed files bring up one wallet: compared after the space, letter case and leading `0x` that do not change it. */
export function seedsAreOneParty(first: string, second: string): boolean {
  const norm = (s: string) => s.trim().toLowerCase().replace(/^0x/, '');
  return norm(first) === norm(second);
}

/** Every reason this machine cannot serve, all at once, before a wallet that takes minutes to sync is brought up; null for none. */
export function refuseToServe(input: {
  readonly network: string;
  readonly present: ServedPreconditions;
  readonly posture: Record<string, string>;
}): string | null {
  const reasons: string[] = [];
  if (input.network !== SERVED_NETWORK) {
    reasons.push(
      `this script serves ${SERVED_NETWORK} and nothing else, and this machine is set to ` +
        `"${input.network}". A server that can spend is a thing to start on one network on ` +
        'purpose, not on whichever one a setting happened to name'
    );
  }
  const missingPosture = POSTURE_REQUIRED.filter((n) => !input.posture[n]);
  if (missingPosture.length > 0) {
    reasons.push(
      `the development script no longer declares ${missingPosture.join(', ')}. Without them ` +
        'the server refuses every wallet sign-in and the page has no wallet to open, so ' +
        'nobody could reach the button this script exists for'
    );
  }
  if (missingPosture.length === 0) {
    const plan = pageStartsFor(input.posture);
    if ('refusals' in plan) {
      reasons.push("the development script's origins cannot be started as they are: " + plan.refusals.join('; '));
    }
  }
  for (const [piece, why] of WHAT_IS_MISSING) if (!input.present[piece]) reasons.push(why);
  if (reasons.length === 0) return null;
  return (
    'the product cannot be served with wallets from this machine:\n\n  ' +
    reasons.join(';\n\n  ') +
    '.\n\nNothing has been brought up and nothing has been spent.'
  );
}

/**
 * What the page will prove with, said before it is served: what was put in place, and what is missing with what it breaks.
 * The page is served either way; `inPlace` is false when anything a device proves with is missing.
 */
export function parametersBeforeServing(o: ParameterOutcome, paramsDir: string): { inPlace: boolean; lines: string[] } {
  const lines: string[] = [];
  for (const f of o.fetched)
    lines.push(`fetched ${f.name} (${f.bytes} bytes) from ${f.from}, checked against its published digest`);
  for (const a of o.setAside)
    lines.push(`${a.from} was not the published file; it was renamed to ${a.to} and replaced`);
  const network = o.unread.filter((u) => u.startsWith('shielded ') && u.includes('(network)'));
  const other = o.unread.filter((u) => !network.includes(u));
  const problems: string[] = [];
  for (const m of o.missing) {
    problems.push(
      `${m.name} is not here and could not be fetched: ${m.why}. These will fail when the page proves them: ` +
        `${m.circuits.join(', ')}. Let this machine reach the source named, or set MIDNIGHT_PARAM_SOURCE to one ` +
        'that serves it, then close this window and start it again'
    );
  }
  if (network.length > 0) {
    problems.push(
      `the network's own shielded circuits could not be read from ${paramsDir}/zswap/9, so every private deposit ` +
        'and private payment will fail when the page proves it. Run npm run vendor-keys, copy the files in ' +
        `apps/wallet/public/keys/zswap/9 into ${paramsDir}/zswap/9, then close this window and start it again`
    );
  }
  for (const u of other) problems.push(`${u}, so the page cannot prove this circuit until that is fixed`);
  if (problems.length === 0) {
    lines.push('every circuit the page proves has its proving parameters here, checked');
    return { inPlace: true, lines };
  }
  lines.push('THE PAGE WILL BE SERVED, BUT NOT EVERYTHING IT PROVES WITH IS IN PLACE:');
  for (const p of problems) lines.push(`  - ${p}.`);
  return { inPlace: false, lines };
}

/** How long the pages have to start answering before the script gives up and says which did not. */
export const PAGES_START_WITHIN_MS = 180_000;

/** What is known about the pages while the script waits for them. */
export interface PagesSoFar {
  /** Every page started, by the label a person reads. */
  readonly labels: readonly string[];
  /** The pages that have answered at their origin. */
  readonly answered: readonly string[];
  /** The pages whose process has ended, and how. */
  readonly ended: readonly { readonly label: string; readonly code: number | null; readonly signal: string | null }[];
  /** How long it has waited so far. */
  readonly waitedMs: number;
}

/**
 * Ready only when every page's origin answers and no page's process has ended; one that ended is a refusal naming it,
 * even if it answered before, because what it answered is no longer served. `wait` means ask again.
 */
export function pagesVerdict(
  s: PagesSoFar,
  limitMs: number = PAGES_START_WITHIN_MS
): { ready: true } | { wait: true } | { refusal: string } {
  if (s.ended.length > 0) {
    const how = s.ended.map((e) => `${e.label} stopped (${e.signal ? `signal ${e.signal}` : `exit ${e.code}`})`);
    return {
      refusal:
        `${how.join('; ')}, so nothing was offered as ready. ` +
        "What resolves it: the page's own lines above say why it stopped - most often another process " +
        'is already serving on its port; stop that one, then run this again.'
    };
  }
  const missing = s.labels.filter((l) => !s.answered.includes(l));
  if (missing.length === 0) return { ready: true };
  if (s.waitedMs < limitMs) return { wait: true };
  return {
    refusal:
      `${missing.join(' and ')} did not answer within ${Math.round(limitMs / 1000)} seconds of being started, ` +
      "so nothing was offered as ready. What resolves it: read the page's own lines above for an error; " +
      'if there is none, the machine is slow to start it - run this again.'
  };
}

/** Asks one origin whether a page answers there: true for a success status, false for anything else or no answer. */
export type AnswersAt = (origin: string) => Promise<boolean>;

/** The one thing the wait needs from a started page's process: to hear when it ends. */
export interface EndsOnce {
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
}

/** The origins something already answers at before any page is started, as a refusal: READY would be said over a page not ours. */
export async function somethingAlreadyServes(
  starts: readonly { readonly label: string; readonly origin: string }[],
  answersAt: AnswersAt
): Promise<string | null> {
  const taken: string[] = [];
  for (const s of starts) if (await answersAt(s.origin)) taken.push(`${s.origin} (${s.label})`);
  if (taken.length === 0) return null;
  return (
    `something is already serving at ${taken.join(' and ')}, before this script started its own page ` +
    'there, so no page was started and nothing was offered as ready. What resolves it: stop whatever is ' +
    'serving there - another copy of this script, the development server, or a page left running - then run this again.'
  );
}

/**
 * Waits until every page answers at its origin, watching each process, and asks once more a pass later for one that dies at once.
 * @param o `started` is in the order of `starts`
 * @throws `pagesVerdict`'s words when a page ended or the wait ran out
 */
export async function waitForThePages(o: {
  readonly starts: readonly { readonly label: string; readonly origin: string }[];
  readonly started: readonly EndsOnce[];
  readonly answersAt: AnswersAt;
  readonly pause?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly limitMs?: number;
}): Promise<void> {
  const pause = o.pause ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const ended: { label: string; code: number | null; signal: string | null }[] = [];
  o.started.forEach((child, i) =>
    child.once('exit', (code, signal) => {
      ended.push({ label: o.starts[i]!.label, code, signal: signal ?? null });
    })
  );
  const answered = new Set<string>();
  const from = now();
  let readyOnce = false;
  for (;;) {
    for (const s of o.starts) {
      if (!answered.has(s.label) && (await o.answersAt(s.origin))) answered.add(s.label);
    }
    const v = pagesVerdict(
      {
        labels: o.starts.map((s) => s.label),
        answered: [...answered],
        ended,
        waitedMs: now() - from
      },
      o.limitMs
    );
    if ('refusal' in v) throw new Error(v.refusal);
    if ('ready' in v) {
      if (readyOnce) return;
      readyOnce = true;
    }
    await pause(1000);
  }
}

const CONSOLE_LEVELS = ['log', 'info', 'warn', 'error', 'debug'] as const;

/**
 * Wraps the console so no string or error printed carries a node's address with the network's project token in its query.
 * `also` runs after, for a caller that knows the token and takes it out wherever else it sits.
 */
export function showNoTokenInTheConsole(
  target: Pick<Console, (typeof CONSOLE_LEVELS)[number]>,
  also: (text: string) => string = (text) => text
): void {
  const shown = (text: string): string => also(shownAddressesIn(text));
  for (const level of CONSOLE_LEVELS) {
    const write = target[level].bind(target);
    target[level] = (...parts: unknown[]) =>
      write(
        ...parts.map((part) =>
          typeof part === 'string'
            ? shown(part)
            : part instanceof Error
              ? shown(String(part.stack ?? part.message))
              : part
        )
      );
  }
}
