/** What the screens ask about tokens, given to them so that the list is read in one place. */
import type { Pasted, TokenNamed, TokenRow, TokenRows } from '../tokens.js';
import type { Holdings, Way } from '../wallets/wallet.js';

export type { Pasted, TokenRow, TokenRows };

export interface Tokens {
  /** The sentence that stands beside the list's mark. */
  readonly verifiedSays: string;
  /** What the list says of a public token, or null for one it does not name. */
  readonly listed: (token: string) => TokenNamed | null;
  /** `also`: public ids beside the list's whose private token is to be known, such as one the person pasted. */
  readonly rows: (holdings: Holdings, way: Way, also?: readonly string[]) => TokenRows;
  readonly pasted: (text: string, holdings: Holdings, way: Way) => Pasted;
}
