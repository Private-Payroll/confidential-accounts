/** Every key of the company a device reaches from its directory's filings as served, before any is believed. */
import type { CompanyKeys } from '../../../src/core/company-key.js';
import { companyKeyOfPayKey, keyCheckOf, openedPrevious } from '../../../src/core/company-key.js';
import type { Hex } from '../../../src/core/crypto.js';
import type { DirectoryFiling, PayKeyCopy } from '../../../src/midnight/seat-directory.js';
import { CompanyKeyBeingChanged, CompanyKeyNotHeld } from './company-key-here.js';

/**
 * Every key of the company this device can reach from the directory's filings as served, before any is believed: the
 * replay that believes them needs the keys first, and a key only lets a record be opened.
 */
export async function keysInTheFilings(
  accountId: string,
  filings: readonly DirectoryFiling[],
  doors: { readonly served: () => Promise<Hex>; readonly payKeyOpened: (copy: PayKeyCopy) => Promise<Hex | null> }
): Promise<CompanyKeys> {
  const at = new Map<number, Hex>();
  let served: Hex | null;
  try {
    served = (await doors.served()).toLowerCase() as Hex;
  } catch {
    /* A seat with no served copy still reaches every key its own copies in the changes open. */
    served = null;
  }
  const changes = filings
    .flatMap((f) => (f?.change?.kind === 'rotate' ? [f.change] : []))
    .filter((c) => Number.isInteger(c.epoch) && c.epoch > 0 && typeof c.keyCheck === 'string');
  const checkAt = new Map<number, string>(changes.map((c) => [c.epoch, c.keyCheck]));
  let opened = false;
  const newestFirst = [...changes].sort((a, b) => b.epoch - a.epoch);
  for (const c of newestFirst) {
    if (served !== null && keyCheckOf(accountId, c.epoch, served) === c.keyCheck) at.set(c.epoch, served);
    for (const w of opened || at.has(c.epoch) ? [] : (c.wraps ?? [])) {
      const payKey = await doors.payKeyOpened(w).catch(() => null); // only this seat's own copy opens; others are passed over
      const key = payKey === null ? null : companyKeyOfPayKey(payKey);
      if (key !== null && keyCheckOf(accountId, c.epoch, key) === c.keyCheck) {
        opened = true;
        at.set(c.epoch, key);
        break;
      }
    }
  }
  for (const c of newestFirst) {
    const k = at.get(c.epoch);
    if (k === undefined) continue;
    let before: Hex | null;
    try {
      before = openedPrevious(k, c.previous);
    } catch {
      /* A link that does not open leads nowhere: the keys below it are reached only through other changes. */
      before = null;
    }
    if (before === null) continue;
    const epochBefore =
      Number.isSafeInteger(c.replaces) && c.replaces! >= 0 && c.replaces! < c.epoch ? c.replaces! : c.epoch - 1;
    if (epochBefore > 0 && keyCheckOf(accountId, epochBefore, before) !== checkAt.get(epochBefore)) continue;
    if (!at.has(epochBefore)) at.set(epochBefore, before);
  }
  if (!at.has(0) && served !== null && ![...at.values()].includes(served)) at.set(0, served);
  const epoch = at.size === 0 ? 0 : Math.max(...at.keys());
  return Object.freeze({
    epoch,
    key: at.get(epoch) ?? ('' as Hex),
    newest: Math.max(0, ...changes.map((c) => c.epoch)),
    keyAt: (e: number): Hex => {
      const k = at.get(e);
      if (k === undefined) throw new CompanyKeyNotHeld(e);
      return k;
    },
    sealing: () => {
      throw new CompanyKeyBeingChanged(
        "the company's keys found from its directory before it is believed seal nothing"
      );
    }
  });
}
