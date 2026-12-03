/* A payroll run as the page shows or asks it, read from the ask's fields, and where the run opened here differs from it. */
import { readVaultAddress } from 'midnight-identity/profile/company-label';
import type { ActIntent } from 'midnight-identity/profile/request';

import { type AssetId, type AssetRegistry, formatAmount, type LedgerForm } from '../../../../src/core/assets.js';
import type { Hex } from '../../../../src/core/crypto.js';
import { canonicalPeriod, legEmployees, listOfRun } from '../../../../src/core/run-legs.js';
import type { Employee, PayrollRun, RunLeg, RunList } from '../../../../src/core/types.js';
import type { ShownLine, Words } from './definition.js';

export const raiseRunWhy = (key: string, values?: Readonly<Record<string, string | number>>): Words => ({
  key: `act.raise-run.why.${key}`,
  ...(values === undefined ? {} : { values })
});
const HEX64 = /^[0-9a-f]{64}$/u;
const WHOLE = /^[1-9][0-9]*$/u;
export const SECONDS = /^[0-9]+$/u;
const INDICES = /^(0|[1-9][0-9]{0,5})(,(0|[1-9][0-9]{0,5})){0,999}$/u;
export const FORMS: Readonly<Record<string, LedgerForm>> = { private: 'shielded', public: 'unshielded' };
const LISTS: readonly RunList[] = ['employees', 'vendors'];

/** A payroll run as the page shows it: what is checked against the run this wallet opens before anything is raised or approved. */
export interface RunShown {
  readonly run?: string;
  readonly period: string;
  readonly list: RunList;
  readonly vault: Hex;
  readonly asset: AssetId;
  readonly form: LedgerForm;
  readonly payees: number;
  readonly total: bigint;
}

/** A run the wallet is asked to draw: the page names no run, and no people or total, which the wallet shows after the draw. */
export interface RunToDraw extends Omit<RunShown, 'run' | 'payees' | 'total'> {
  readonly run?: undefined;
  readonly payees?: undefined;
  readonly total?: undefined;
}

/** What the page asks the wallet to raise, read from its fields. */
export type RunAsked = (RunShown | RunToDraw) & {
  readonly opensAt?: bigint;
  readonly closesAt?: bigint;
  readonly indices?: readonly number[];
  readonly proposal?: string;
};

/** Whether the page names the run it shows, with its people and total, rather than asking the wallet to draw one. */
export const isShown = (a: RunAsked): a is RunShown & RunAsked => a.payees !== undefined && a.total !== undefined;

/** The run the page shows, or with `counted` false a run to draw, which names no people or total. */
function runOf(intent: ActIntent, counted: true): RunShown | Words;
function runOf(intent: ActIntent, counted: boolean): RunShown | RunToDraw | Words;
function runOf(intent: ActIntent, counted: boolean): RunShown | RunToDraw | Words {
  const f = intent.fields;
  const vault = readVaultAddress(f['vault']);
  if (vault === null) return raiseRunWhy('not-a-run', { says: 'it names no vault to pay it from' });
  if (f['token'] === undefined || !HEX64.test(f['token']))
    return raiseRunWhy('not-a-run', { says: 'it names no currency' });
  const form = FORMS[f['form'] ?? ''];
  if (form === undefined)
    return raiseRunWhy('not-a-run', { says: 'it does not say whether the payments are private or public' });
  if (counted) {
    if (!WHOLE.test(f['payees'] ?? '') || f['payees']!.length > 6)
      return raiseRunWhy('not-a-run', { says: 'it does not say how many people it pays' });
    if (!WHOLE.test(f['total'] ?? '')) return raiseRunWhy('not-a-run', { says: 'it does not say what it pays in all' });
  } else if (f['payees'] !== undefined || f['total'] !== undefined) {
    return raiseRunWhy('not-a-run', {
      says: 'it gives people or a total for a run it does not name. A run the page does not name is drawn here and its people and total are shown here, so leave them out, or name the run they belong to'
    });
  }
  let period: string;
  try {
    period = canonicalPeriod(f['period'] ?? '');
  } catch {
    return raiseRunWhy('not-a-run', { says: 'it names no month the run pays for' });
  }
  const list = LISTS.find((l) => l === (f['list'] ?? 'employees'));
  if (list === undefined) return raiseRunWhy('not-a-run', { says: 'it pays neither the employees nor the vendors' });
  const run = { period, list, vault: vault as Hex, asset: f['token'] as AssetId, form };
  if (!counted) return run;
  return {
    ...(f['run'] === undefined ? {} : { run: f['run'] }),
    ...run,
    payees: Number(f['payees']),
    total: BigInt(f['total']!)
  };
}

/** The run the page shows, read from its fields, or the words of why it is not one. */
export function runShownOf(intent: ActIntent): RunShown | Words {
  return runOf(intent, true);
}

/** What the page asks to raise, read from its fields: the run shown, and its window, the people a retry pays or the proposal sent again. */
export function runAskedOf(intent: ActIntent): RunAsked | Words {
  const f = intent.fields;
  if (f['run'] === undefined && f['proposal'] !== undefined)
    return raiseRunWhy('not-a-run', { says: 'a proposal is sent again only beside the run it raises. Name that run' });
  if (f['run'] === undefined && f['indices'] !== undefined)
    return raiseRunWhy('not-a-run', { says: 'a retry pays people of a run already raised. Name that run' });
  const shown = runOf(intent, f['run'] !== undefined);
  if ('key' in shown) return shown;
  if (f['proposal'] !== undefined) {
    if (f['indices'] !== undefined)
      return raiseRunWhy('not-a-run', { says: 'a proposal sent again keeps the people it was written down with' });
  }
  if (
    f['opensAt'] === undefined ||
    f['closesAt'] === undefined ||
    !SECONDS.test(f['opensAt']) ||
    !SECONDS.test(f['closesAt'])
  ) {
    return raiseRunWhy('no-window');
  }
  const opensAt = BigInt(f['opensAt']);
  const closesAt = BigInt(f['closesAt']);
  if (opensAt >= closesAt) return raiseRunWhy('no-window');
  if (f['proposal'] !== undefined) return { ...shown, opensAt, closesAt, proposal: f['proposal'] };
  if (f['indices'] === undefined) return { ...shown, opensAt, closesAt };
  if (!INDICES.test(f['indices']))
    return raiseRunWhy('not-a-run', { says: "it does not say which of the run's people the retry pays" });
  const indices = f['indices'].split(',').map(Number);
  if (!isShown(shown) || new Set(indices).size !== indices.length || indices.length !== shown.payees) {
    return raiseRunWhy('not-a-run', { says: 'the people the retry pays are not the number of people it shows' });
  }
  return { ...shown, opensAt, closesAt, indices };
}

/** A window that opens at or before now is refused: a run whose window has opened can no longer be withdrawn. */
export const windowOpenRefusal = (opensAt: bigint, nowMs: number): Words | null =>
  opensAt <= BigInt(Math.floor(nowMs / 1000))
    ? raiseRunWhy('window-open', { opensAt: new Date(Number(opensAt) * 1000).toISOString() })
    : null;

/** The people a raise, a retry or a raise sent again pays, the vault and the window it was written down with, as the run opened here holds them. */
export interface RunPart {
  readonly people: readonly Employee[];
  readonly vault?: Hex;
  readonly opensAt?: bigint;
  readonly closesAt?: bigint;
  readonly retry: boolean;
}

/** Which part of the run this is: the leg, a retry of some of its people, or a proposal written down for one of them. */
export const partOf = (
  run: PayrollRun,
  leg: RunLeg,
  asked: Pick<RunAsked, 'indices' | 'proposal'>
): RunPart | string => {
  const onTheLeg = legEmployees(run, leg);
  const recorded = run.payout?.[leg];
  if (asked.proposal !== undefined) {
    if (run.proposalIds?.[leg] === asked.proposal && recorded !== undefined) {
      return {
        people: onTheLeg,
        vault: recorded.vault,
        opensAt: recorded.opensAt,
        closesAt: recorded.closesAt,
        retry: false
      };
    }
    const retry = recorded?.retries?.find((x) => x.proposalId === asked.proposal);
    if (retry === undefined) return 'the run holds no proposal by that name for this leg';
    return {
      people: retry.originalIndices.map((i) => onTheLeg[i]!),
      vault: retry.vault,
      opensAt: retry.opensAt,
      closesAt: retry.closesAt,
      retry: true
    };
  }
  if (asked.indices !== undefined) {
    if (asked.indices.some((i) => i >= onTheLeg.length)) return 'the retry names a person the run does not pay';
    return {
      people: asked.indices.map((i) => onTheLeg[i]!),
      ...(recorded === undefined ? {} : { vault: recorded.vault }),
      retry: true
    };
  }
  return { people: onTheLeg, retry: false };
};

/** Where the run opened here differs from what the page showed, in words, or null when it is exactly that. */
export const runNotAsShown = (
  run: PayrollRun,
  part: RunPart,
  shown: RunShown & Pick<RunAsked, 'opensAt' | 'closesAt'>
): string | null => {
  if (shown.run !== undefined && run.id !== shown.run) return 'it is another run';
  if (listOfRun(run) !== shown.list) return `it pays the company's ${listOfRun(run)}, not its ${shown.list}`;
  if (run.period !== shown.period) return `it pays for ${run.period}, not ${shown.period}`;
  if (part.people.length !== shown.payees) return `it pays ${part.people.length} people, not ${shown.payees}`;
  const total = part.people.reduce((a, e) => a + e.amount, 0n);
  if (total !== shown.total) return 'it pays another total';
  if (part.vault !== undefined && part.vault.toLowerCase() !== shown.vault.toLowerCase())
    return 'it pays from another vault';
  if (
    part.opensAt !== undefined &&
    shown.opensAt !== undefined &&
    (BigInt(part.opensAt) !== shown.opensAt || BigInt(part.closesAt ?? -1n) !== shown.closesAt)
  ) {
    return 'it was written down with another payment window';
  }
  return null;
};

/**
 * The lines that show the run, each as the page's, and what its form makes public. With `toDraw` (a raise that names no
 * run) the page names no people or total, so neither is shown here: the wallet shows them after the draw.
 */
export const runShownLines = (
  intent: ActIntent,
  registry: AssetRegistry,
  prefix: string,
  toDraw = false
): ShownLine[] => {
  const f = intent.fields;
  const asset = f['token'] === undefined || !HEX64.test(f['token']) ? null : registry.find(f['token'] as AssetId);
  const total = f['total'] ?? '';
  return [
    ...(f['run'] === undefined ? [] : [{ key: `${prefix}.run`, values: { run: f['run'] }, from: 'page' as const }]),
    {
      key: (f['list'] ?? 'employees') === 'vendors' ? `${prefix}.list-vendors` : `${prefix}.list-employees`,
      from: 'page' as const
    },
    { key: `${prefix}.period`, values: { period: f['period'] ?? '' }, from: 'page' as const },
    ...(toDraw
      ? []
      : [
          { key: `${prefix}.payees`, values: { payees: f['payees'] ?? '' }, from: 'page' as const },
          asset === null || !SECONDS.test(total)
            ? { key: `${prefix}.total-raw`, values: { total, token: f['token'] ?? '' }, from: 'page' as const }
            : {
                key: `${prefix}.total`,
                values: { shown: formatAmount(BigInt(total), asset), symbol: asset.symbol },
                from: 'page' as const
              }
        ]),
    { key: `${prefix}.vault`, values: { vault: f['vault'] ?? '' }, from: 'page' as const },
    ...(FORMS[f['form'] ?? ''] === 'unshielded'
      ? [{ key: `${prefix}.public`, from: 'action' as const }]
      : FORMS[f['form'] ?? ''] === 'shielded'
        ? [{ key: `${prefix}.private`, from: 'action' as const }]
        : [])
  ];
};
