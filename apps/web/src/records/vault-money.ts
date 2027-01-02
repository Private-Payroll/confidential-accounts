/** What a vault holds, privately and publicly, read on this device for a tile and for the vault's own page. */
import { useEffect, useRef, useState } from 'react';

import { readVaultPublicMoney } from '../adapters/company-vaults-read.js';
import { vaultReadAgainIn } from '../adapters/filing-judge.js';
import {
  PRIVATE_MONEY,
  readVaultPrivateMoney,
  type VaultPrivateMoney as VaultPrivateMoneyHeld
} from '../adapters/vault-private-money.js';
import type { VaultPublicMoney as VaultPublicMoneyHeld } from '../adapters/vault-public-money.js';
import { useSession } from '../session.js';
import { useCompanyView } from './company-records.js';
import { isSame } from './same-question.js';

/**
 * Where one side of a vault's money stands: being read, or not readable. Only the public side uses `unreadable`; the
 * private side says what it found itself.
 */
export const MONEY = { reading: 'reading', unreadable: 'unreadable' } as const;
type Side<T> = T | (typeof MONEY)[keyof typeof MONEY];

/**
 * A vault's money, each side read on its own on this device. The public side is read at the indexer the person's own
 * wallet names, never from our service.
 */
export interface VaultMoney {
  private: typeof MONEY.reading | VaultPrivateMoneyHeld;
  public: Side<VaultPublicMoneyHeld>;
}

/** Whether a vault is read holding any money, privately or publicly; a side still being read, or unread, holds none here. */
export const holdsMoney = (m: VaultMoney): boolean =>
  (m.private !== MONEY.reading && m.private.of === PRIVATE_MONEY.held && m.private.amounts.length > 0) ||
  (typeof m.public !== 'string' && m.public.amounts.length > 0);

const NOT_READ_YET: VaultMoney = { private: MONEY.reading, public: MONEY.reading };
/** Whether the private side was read: holding nothing yet counts, a record not believed or a read that failed does not. */
export const privateSideRead = (m: VaultMoney): boolean =>
  m.private !== MONEY.reading && (m.private.of === PRIVATE_MONEY.held || m.private.of === PRIVATE_MONEY.nothingYet);
export const publicSideRead = (m: VaultMoney): boolean => typeof m.public !== 'string';

/** What a vault holds, each side read on its own, afresh when `asked` changes or the page opens a new view, and when both
 * sides were last read together. */
export function useVaultMoneyRead(
  company: string,
  vault: string,
  asked = 0
): { readonly money: VaultMoney; readonly readAt: Date | null } {
  const { person } = useSession();
  const view = useCompanyView();
  /* What the answers now awaited are for, so an answer to an earlier question is never shown for this one. */
  const question = [person.id, company, view, vault, asked] as const;
  const [found, setFound] = useState<{ of: readonly unknown[]; money: VaultMoney; readAt: Date | null }>({
    of: [],
    money: NOT_READ_YET,
    readAt: null
  });
  /* A change of `asked` after the first draw is a press to read again: the view hands out its round, so a screen drawn
   * again never reuses one. */
  const pressed = useRef(asked);
  const again = useRef<{ readonly view: typeof view; readonly round: number }>({ view: null, round: 0 });
  useEffect(() => {
    const wasPressed = asked !== pressed.current;
    pressed.current = asked;
    if (view === null || view.company !== company) return undefined;
    if (wasPressed) again.current = { view, round: vaultReadAgainIn(view) };
    const round = again.current.view === view ? again.current.round : 0;
    const of = [person.id, company, view, vault, asked];
    let alive = true;
    const take = (side: Partial<VaultMoney>): void => {
      if (!alive) return;
      const at = new Date();
      setFound((was) => {
        const money = { ...(isSame(was.of, of) ? was.money : NOT_READ_YET), ...side };
        return { of, money, readAt: privateSideRead(money) && publicSideRead(money) ? at : was.readAt };
      });
    };
    void readVaultPrivateMoney(person.id, view, vault, { round }).then((h) => take({ private: h }));
    void readVaultPublicMoney(person.id, view, vault, round).then((h) => take({ public: h ?? MONEY.unreadable }));
    return () => {
      alive = false;
    };
  }, [person.id, company, view, vault, asked]);
  return { money: isSame(found.of, question) ? found.money : NOT_READ_YET, readAt: found.readAt };
}

export const useVaultMoney = (company: string, vault: string, asked = 0): VaultMoney =>
  useVaultMoneyRead(company, vault, asked).money;
