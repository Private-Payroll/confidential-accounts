/** The tokens as the screens ask about them, over the one list. */
/* First, since the converter's library expects a Buffer. */
import 'midnight-identity/browser';

import { VERIFIED_SAYS } from 'vaults-core/core/converter-tokens.js';

import type { Tokens } from './screens/tokens-view.js';
import { namedOnTheList, pasted, rowsOf } from './tokens.js';

export const tokens: Tokens = {
  verifiedSays: VERIFIED_SAYS,
  listed: namedOnTheList,
  rows: (holdings, way, also) => rowsOf(holdings, way, also),
  pasted: (text, holdings, way) => pasted(text, holdings, way)
};
