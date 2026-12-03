/* The records the service's answers to a screen's calls carried, and what its reads asked, held to the wallet's rule: a list
 * carries every record of its kind once, a read only what it asked; asked counts are held as the company grows. */

import {
  askedByKind,
  carriedNotAsHeld,
  recordsCarried
} from '../../../wallet/src/actions/records-carried.test-support.js';
import type { CompanyHeld } from './company-harness.test-support.js';

/** One call as answered: its route, path and body, the records its answer carried, how it broke the rule, or null, and its place in the order sent. */
export interface Called {
  readonly route: string;
  readonly method: string;
  readonly path: string;
  readonly body: string | undefined;
  readonly records: readonly string[];
  readonly notAsHeld: string | null;
  readonly sent: number;
}

/** A call and the service's answer to it, logged with the records the answer carried and its place in the order sent. */
export const calledAs = async (
  route: string,
  method: string,
  path: string,
  body: string | undefined,
  answer: { readonly status: number; readonly body: unknown },
  sent: number
): Promise<Called> => {
  const records = answer.status < 300 ? recordsCarried(method, path, body, answer.body) : [];
  return { route, method, path, body, records, notAsHeld: await carriedNotAsHeld(method, path, body, records), sent };
};

/** Each call whose answer broke the rule what it carries is held to, named by where it was made, its route and how. */
export const carriedNotAsHeldIn = (where: string, calls: readonly Called[]): string[] =>
  calls.flatMap((c) => (c.notAsHeld === null ? [] : [`${where}: ${c.route} ${c.notAsHeld}`]));

/* The kind of an asked record as a page's counts name it: a company record by its kind, a vault's record by its name, the directory by itself. */
const kindOf = (name: string): string => {
  const [what, a, b] = name.split(' ');
  return what === 'vault' ? `vault ${b}` : what === 'record' ? `record ${a}` : name;
};
/* The records each read of a call log asked, by route, call and kind, as the wallet's counts count them. */
const askedEachCall = (calls: readonly Called[]): Map<string, number> => askedByKind({ log: calls }, kindOf);
/* The records the reads of a call log asked, by route and kind, whichever call asked them. */
const askedByRoute = (calls: readonly Called[]): Map<string, number> => {
  const by = new Map<string, number>();
  for (const [at, n] of askedEachCall(calls)) {
    const key = at.replace(/ call \d+ asks /u, ' asks ');
    by.set(key, (by.get(key) ?? 0) + n);
  }
  return by;
};
/* What a key of `askedEachCall` or `askedByRoute` names as the kind asked. */
const kindIn = (at: string): string => at.slice(at.indexOf(' asks ') + ' asks '.length);

/* The record kinds a page's reads ask more of as the company grows, each with what it asks one more for, and why; every
 * other kind is asked the same at every size. */
type Grown = keyof CompanyHeld;
const EACH_VAULT = {
  with: [['vaults']],
  why: "a page reads each vault's name and each vault's own records, their newest versions and their proofs, one of each for each vault"
} as const;
export const PAGE_ASKED_GROWS_WITH: Readonly<
  Record<
    string,
    { readonly with: readonly (readonly Grown[])[]; readonly why: string; readonly pages?: readonly string[] }
  >
> = Object.freeze({
  ...Object.fromEntries(
    ['pool', 'deposit-journal', 'payment-journal', 'nonce-secret'].flatMap((k) => [
      [`record ${k}`, EACH_VAULT],
      [`vault ${k}`, EACH_VAULT]
    ])
  ),
  'record vault-info': EACH_VAULT,
  'record person': {
    with: [['people']],
    why: 'a page that shows the people checks each person record the people list carries against its newest entered version'
  },
  'record vendor': {
    with: [['vendors']],
    why: 'a page that shows the vendors reads each vendor record and checks it against its newest entered version'
  },
  'record spending-policy': {
    with: [['policies']],
    why: 'a page that shows the spending policies in force reads each policy record the chain holds a commitment for and checks it against its newest entered version',
    pages: ['policies']
  }
});

/**
 * Each record kind a read asked differently at the company grown than at its first size, by route, call and kind: allowed
 * only for a kind `PAGE_ASKED_GROWS_WITH` names, one more per one more held, on the pages it names.
 */
export const askedBeyondWhatGrew = (
  where: string,
  wasCalls: readonly Called[],
  nowCalls: readonly Called[],
  held: readonly [CompanyHeld, CompanyHeld],
  labels: readonly [string, string],
  page?: string
): string[] => {
  const [was, now] = [askedEachCall(wasCalls), askedEachCall(nowCalls)];
  return [...new Set([...was.keys(), ...now.keys()])].flatMap((k) => {
    const [n, m] = [was.get(k) ?? 0, now.get(k) ?? 0];
    if (n === m) return [];
    const row = PAGE_ASKED_GROWS_WITH[kindIn(k)];
    const granted = row !== undefined && (row.pages === undefined || (page !== undefined && row.pages.includes(page)));
    const ways = (granted ? row.with : []).map((sum) => n + sum.reduce((d, g) => d + held[1][g] - held[0][g], 0));
    if (n > 0 && m > 0 && ways.includes(m)) return [];
    return [`${where}: ${k} ${n} ${labels[0]}, ${m} ${labels[1]}, where ${[n, ...ways].join(' or ')} are held`];
  });
};

/**
 * Each kind a press asked at only one of the two sizes, by where it was counted, route, kind and both counts. A press files
 * records of its own, so it is held to the kinds it asks only.
 */
export const askedKindsChanged = (
  where: string,
  wasCalls: readonly Called[],
  nowCalls: readonly Called[],
  labels: readonly [string, string]
): string[] => {
  const [was, now] = [askedByRoute(wasCalls), askedByRoute(nowCalls)];
  return [...new Set([...was.keys(), ...now.keys()])]
    .filter((k) => ((was.get(k) ?? 0) === 0) !== ((now.get(k) ?? 0) === 0))
    .map((k) => `${where}: ${k} ${was.get(k) ?? 0} ${labels[0]}, ${now.get(k) ?? 0} ${labels[1]}`);
};
