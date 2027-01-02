/** The page's payments: what runs, what ended, what is unfinished, and which of those the person has had looked at. */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import type { Conversions } from '../conversion.js';
import type { Conversion, PageWallet } from '../wallets/wallet.js';
import type { FormFacts } from './form-state.js';

export function useConversions(conversions: Conversions) {
  const state = useSyncExternalStore(conversions.watch, conversions.state);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    /* Another tab may have changed what is kept, so it is read again when this one is looked at. */
    const read = () => void (document.visibilityState === 'visible' ? conversions.read() : undefined);
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [conversions]);

  const { unfinished } = state;
  const open = unfinished.of === 'read' ? unfinished.conversions.filter(({ id }) => !checked.has(id)) : [];
  let closed: FormFacts['closed'] = open.length > 0 ? 'unfinished' : null;
  if (unfinished.of === 'reading') closed = 'reading';
  if (unfinished.of === 'not-read') closed = 'unread';

  const all = unfinished.of === 'read' ? unfinished.conversions : [];
  /* A payment the person has checked, or whose end they have seen, no longer stops them from using the form. */
  const seen = useCallback((id: string) => setChecked((was) => new Set(was).add(id)), []);
  const check = useCallback(
    (wallet: PageWallet, conversion: Conversion) => {
      seen(conversion.id);
      void conversions.next(wallet, conversion, 'look');
    },
    [conversions, seen]
  );
  return { state, all, closed, seen, check };
}
