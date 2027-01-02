/** The company's records checked here from their first header to the head on chain, whatever head this device started from. */
import type { Hex } from 'vaults-core/core/crypto.js';
import {
  type CheckedHead,
  checkForward,
  GENESIS,
  type HeadStep,
  type TransitionInput,
  type TransitionStop
} from 'vaults-core/midnight/record-tree.js';

import type { AnchorsOnChain } from './governed-call-builder.js';
import type { TreeService } from './record-entered-here.js';
import { keptAfter } from './records-as-anchored.js';
import type { CheckedHeadsStore } from './tree-kept-here.js';

/** What the full check asks of this device. */
export interface FullCheckDoors {
  readonly accountId: string;
  readonly tree: TreeService;
  /** The account's history at the indexer the person's own wallet names. */
  readonly onChain: () => Promise<Pick<AnchorsOnChain, 'landed'>>;
  /** The head after each step, by the account's own functions in the page's worker. */
  readonly headsOf: (steps: readonly HeadStep[]) => Promise<readonly Hex[]>;
  /** Which seat the directory as anchored at a version says holds a key, for a filing or for anchoring. */
  readonly seatOf: TransitionInput['seatOf'];
  readonly checked: CheckedHeadsStore;
  readonly pageSize?: number;
}

/** Where a full check's progress is kept beside the heads a device that started from a later head keeps. */
const FULL_CHECK_APART = '#checked-from-the-first';

/**
 * The full check: every header of the company's records from the first, checked here against the one before it up to the
 * chain's head, a page at a time from the last head checked; `not-given` where withheld, `dishonest` naming the key.
 */
export async function fullCheckHere(
  doors: FullCheckDoors
): Promise<{ readonly reached: CheckedHead; readonly stop: TransitionStop | null }> {
  const company = doors.accountId;
  const { landed } = await doors.onChain();
  const kept = await doors.checked.read(company);
  /*
   * A device that started from a later head (`CheckedHeads.from`) keeps that start while this check runs, and keeps the
   * check's progress beside it. The check replaces the start only once it has reached the head on the chain.
   */
  const own = kept === null || kept.from === undefined;
  const where = own ? company : `${company}${FULL_CHECK_APART}`;
  let progress = own ? kept : await doors.checked.read(where);
  const chainHead = landed.length === 0 ? GENESIS.head : landed[landed.length - 1]!.head.toLowerCase();
  const r = await checkForward({
    company,
    from: progress?.fromZero ?? GENESIS,
    landed: new Set(landed.map((l) => l.head.toLowerCase())),
    chainHead,
    headersAfter: (seq, limit) => doors.tree.headersAfter(company, seq, limit),
    headsOf: doors.headsOf,
    seatOf: doors.seatOf,
    pageSize: doors.pageSize,
    keep: async (c) => {
      progress = keptAfter(progress, c, true);
      await doors.checked.write(where, progress);
    }
  });
  if (!own && r.stop === null && r.reached.head === chainHead && progress !== null)
    await doors.checked.write(company, progress);
  return r;
}
