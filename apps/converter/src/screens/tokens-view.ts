/** What the screens ask about tokens. It is handed to them, so that only one place reads the list. */
import type { Pasted, TokenNamed, TokenRow, TokenRows } from '../tokens.js';
import type { Holdings, Way } from '../wallets/wallet.js';

export type { Pasted, TokenRow, TokenRows };

export interface Tokens {
  /** The sentence that stands beside the list's mark. */
  readonly verifiedSays: string;
  /** What the list says of a public token, or null for one it does not name. */
  readonly listed: (token: string) => TokenNamed | null;
  /**
   * `also` holds the public ids of tokens that are not on the list but whose private form should still be recognised,
   * such as one the person pasted.
   */
  readonly rows: (holdings: Holdings, way: Way, also?: readonly string[]) => TokenRows;
  readonly pasted: (text: string, holdings: Holdings, way: Way) => Pasted;
}
