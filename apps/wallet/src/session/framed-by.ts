// The page whose frame a new wallet and an unlock may run in; every other ceremony stays in the wallet's own tab.
import { EMBEDDER } from '../page-origin.js';

export const FRAMED_BY: readonly string[] = EMBEDDER === null ? [] : [EMBEDDER];
