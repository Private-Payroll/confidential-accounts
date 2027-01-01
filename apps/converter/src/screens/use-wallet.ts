/** The wallet the person chose and what it said it holds. Each ask of it is made straight from a press. */
import { useCallback, useRef, useState } from 'react';

import type { Connected, PageWallet } from '../wallets/wallet.js';
import type { Seen } from './form-state.js';

const NOTHING: Seen = { holdings: null, stale: false, stop: null };

export function useWallet() {
  const [wallet, setWallet] = useState<PageWallet | null>(null);
  const [seen, setSeen] = useState<Seen>(NOTHING);
  const [laceCannot, setLaceCannot] = useState(false);

  /* Which ask is the newest. A wallet answers when the person does, perhaps after another was chosen or a payment was made. */
  const newest = useRef(0);
  const ask = useCallback((asked: Promise<Connected>) => {
    newest.current += 1;
    const mine = newest.current;
    void asked.then((answer) => {
      if (mine !== newest.current) return;
      if (answer.of === 'connected') return setSeen({ holdings: answer.holdings, stale: false, stop: null });
      /* A wallet that cannot convert here is no wallet chosen, and is not offered again this visit. */
      if (answer.why === 'cannot-convert') {
        setWallet(null);
        setLaceCannot(true);
      }
      /* A person who said no to being read is left where they were, with why. */
      return setSeen((was) => ({ ...was, stop: answer.why }));
    });
  }, []);
  const connect = useCallback(
    (chosen: PageWallet) => {
      const asked = chosen.connect();
      setWallet(chosen);
      setSeen(NOTHING);
      ask(asked);
    },
    [ask]
  );
  const read = useCallback(() => {
    if (wallet === null) return;
    ask(seen.holdings === null && !seen.stale ? wallet.connect() : wallet.holdings());
  }, [wallet, seen, ask]);
  /* A payment may have moved what is held, so what was read before is not shown again. */
  const outdate = useCallback(() => {
    newest.current += 1;
    setSeen({ holdings: null, stale: true, stop: null });
  }, []);

  return { wallet, seen, laceCannot, connect, read, outdate };
}
