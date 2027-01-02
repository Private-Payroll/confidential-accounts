/** What a deployment must hold before it can add a fee to what a company's own wallet sends: somebody to pay it. */
import type { FeePayer } from 'vaults-core/midnight/ledger.js';

/** The fee payer and nothing else: no key here can change a contract, and none signs for a company. */
export interface WriteCapability {
  /** Adds the fee. The only thing this service can spend with. */
  readonly sponsor: FeePayer;
}

/* The message says what is missing, not what to type, because it is read in a health route, a log or a console. */
const NOBODY_PAYS =
  'this deployment can read the chain and cannot write to it: nothing is wired to pay the transaction fee, so there is ' +
  'nothing to pay it with. Reading an account, its balances and its open rounds works.';

/** Why this deployment pays no fee, or null when it can; `undefined` is a deployment built only to watch. */
export function refusalForCapability(capability: WriteCapability | undefined): string | null {
  /* The payer is checked for the one method a fee needs: an empty object would fail only once a fee was asked for. */
  const payer: unknown = capability?.sponsor;
  const pays =
    typeof payer === 'object' && payer !== null && typeof Reflect.get(payer, 'addFeeToHandBack') === 'function';
  return pays ? null : NOBODY_PAYS;
}
