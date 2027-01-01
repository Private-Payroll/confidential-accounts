/** The token list and what reads it, fetched when first needed: it brings the converter's library. */
import { useEffect, useState } from 'react';

import type { Tokens } from './tokens-view.js';

/** Null until it has arrived, and nothing that names a token or an amount is drawn before then. Beside it, whether it failed. */
export function useTokens(load: () => PromiseLike<Tokens>, wanted: boolean) {
  const [tokens, setTokens] = useState<Tokens | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (wanted) void load().then(setTokens, () => setFailed(true));
  }, [load, wanted]);
  return { tokens, failed };
}
