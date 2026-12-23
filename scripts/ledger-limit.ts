/**
 * Stops the suite when a compiled contract's two statements of where its ledger fields sit disagree, since every
 * reader finds a field at the path the compiler states and a moved path reads the wrong place with no error.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CONTRACT_TABLE } from 'vaults-contracts/contract-sources';
import { fieldTablesDisagree, indexDescriptor } from 'vaults-contracts/scripts/artifact-scan';
import { messageOf } from 'vaults-core/core/what-was-thrown.js';
import { type FieldPath, fieldPathsOf } from 'vaults-core/midnight/ledger-field-paths.js';

/** One compiled contract the guard reads, and the command that builds it. */
export type LedgerLimitTarget = {
  readonly label: string;
  readonly managed: string;
  readonly door: string;
};

/** Every contract in the table, at the folder its compile writes. */
export const LEDGER_LIMIT_TARGETS: readonly LedgerLimitTarget[] = Object.values(CONTRACT_TABLE).map((c) => ({
  label: c.name,
  managed: c.compiled,
  door: 'npm run compact:fast'
}));

export type LimitRefusalKind = 'missing' | 'instruments-disagree';

export type LimitRefusal = {
  readonly kind: LimitRefusalKind;
  readonly label: string;
  readonly door: string;
  readonly detail: string;
};

/**
 * Every field's path as `contract-info.json` states it, once the `ledger()` accessors read each field at the same path.
 * @throws naming each field the two place apart.
 */
export function readPaths(root: string, managed: string): readonly FieldPath[] {
  const stated = fieldPathsOf(JSON.parse(readFileSync(join(root, managed, 'compiler', 'contract-info.json'), 'utf8')));
  const moduleText = readFileSync(join(root, managed, 'contract', 'index.js'), 'utf8');
  const apart = fieldTablesDisagree(stated, moduleText, indexDescriptor(moduleText));
  if (apart.length > 0) {
    throw new Error(
      `ledger-limit: the two instruments disagree about ${managed}:\n  ${apart.join('\n  ')}\n` +
        'One of them is being read wrongly and this guard will not pick. Nothing was asserted.'
    );
  }
  return stated;
}

/**
 * What stops the suite for each target, an empty list when every contract's paths agree.
 * @throws when given no target, since a check over nothing cannot fail.
 */
export function limitRefusals(root: string, targets: readonly LedgerLimitTarget[]): LimitRefusal[] {
  if (targets.length === 0) {
    throw new Error(
      'ledger-limit: asked to check ZERO artifacts. A check over nothing cannot fail, so this is an ' +
        'error rather than a pass. Something has emptied LEDGER_LIMIT_TARGETS.'
    );
  }
  return targets.flatMap((t): LimitRefusal[] => {
    const dir = join(root, t.managed);
    if (!existsSync(join(dir, 'compiler', 'contract-info.json')) || !existsSync(join(dir, 'contract', 'index.js'))) {
      return [{ kind: 'missing', label: t.label, door: t.door, detail: `${t.managed} has not been compiled here` }];
    }
    try {
      readPaths(root, t.managed);
      return [];
    } catch (e) {
      return [{ kind: 'instruments-disagree', label: t.label, door: t.door, detail: messageOf(e) }];
    }
  });
}

/** The refusal as a person reads it: what stopped, and the door that resolves it where one does. */
export function limitRefusalText(refusals: readonly LimitRefusal[]): string {
  const out = ['', '  THE BUILD DID NOT RUN.', ''];
  out.push('  A READER FINDS EACH LEDGER FIELD AT THE PATH THE COMPILER STATES, SO THE COMPILER');
  out.push('  MUST STATE ONE PATH PER FIELD. Where it does not, every reader could read the wrong');
  out.push('  place with no error anywhere.', '');
  for (const r of refusals) {
    out.push(`  ${r.label}  —  ${r.detail}`, '');
    out.push(
      r.kind === 'missing'
        ? `      Run ${r.door}, then run this again.`
        : '      NO DOOR RESOLVES THIS. Two instruments read the same artifact differently and\n' +
            '      one of them is wrong; scripts/ledger-limit.ts is where that is settled.'
    );
    out.push('');
  }
  return out.join('\n');
}

/** @throws the refusal text when any target's fields cannot be placed by both instruments. */
export function assertLedgerLimit(root: string, targets: readonly LedgerLimitTarget[] = LEDGER_LIMIT_TARGETS): void {
  const refusals = limitRefusals(root, targets);
  if (refusals.length > 0) throw new Error(limitRefusalText(refusals));
}
