/** What a call this wallet sends straight to the chain must be: the one call, the registry put or the vault call asked for. */
import { type ChainCall } from '../../../../packages/web-shared/src/hand-over.js';
import {
  bare,
  movesNoPrivateCoin,
  movesNoPublicCoin,
  nameOf,
  paysNoFeeOfItsOwn,
  type SubmittedTransaction
} from '../../../../src/midnight/account-deploy.js';
import { registryPutRefusal } from '../../../../src/wiring/registry-call-checks.js';
import { isVaultCallKind, movesNothing, vaultCallRefusal } from '../../../../src/wiring/vault-call-checks.js';
import { balancedIn, privateOffersOf, segmentsOf } from '../../../../src/wiring/what-a-transaction-carries.js';

/** Why the call owes or leaves over a token that is not its DUST fee, or null when it does not. */
const owesMoreThanItsFee = (tx: SubmittedTransaction): string | null =>
  balancedIn(tx, segmentsOf(tx, true)) ? null : 'it owes or leaves over money that is not its fee';

/**
 * Why this is not one call to `circuit` on the contract at `account` (`to` names it in the refusal) that moves no coin,
 * or null when it is: read off the proven call before the wallet adds anything to it.
 */
export function notOneCallRefusal(
  tx: SubmittedTransaction,
  account: string,
  circuit: string,
  to = "the company's account"
): string | null {
  const actions = [];
  for (const intent of tx.intents?.values() ?? []) {
    actions.push(...intent.actions);
    if (!movesNoPublicCoin(intent.guaranteedUnshieldedOffer) || !movesNoPublicCoin(intent.fallibleUnshieldedOffer))
      return 'it moves public money';
    if (!paysNoFeeOfItsOwn(intent)) return 'it already spends or registers DUST';
  }
  const [call, ...more] = actions;
  if (call === undefined || more.length > 0) return `it makes ${actions.length} calls, and this step makes one`;
  if (!('entryPoint' in call) || bare(call.address) !== bare(account)) return `it calls another contract than ${to}`;
  const called = nameOf(call.entryPoint);
  if (called !== circuit) return `it calls "${called}", and this step calls "${circuit}"`;
  if (!privateOffersOf(tx).every(movesNoPrivateCoin)) return 'it spends or makes a coin';
  return owesMoreThanItsFee(tx);
}

/**
 * Why the proven call is not what `expected` says is sent, or null when it is: the one call, the registry put or the
 * vault call the service itself holds to the same table of checks.
 */
export function notWhatIsSentRefusal(tx: SubmittedTransaction, expected: ChainCall): string | null {
  if (expected.kind === 'account-call') return notOneCallRefusal(tx, expected.contract, expected.circuit);
  if (expected.kind === 'registry-put') return registryPutRefusal(tx, expected.contract) ?? owesMoreThanItsFee(tx);
  if (!isVaultCallKind(expected.kind)) return 'it is not a kind of call this wallet sends';
  const refused = vaultCallRefusal(expected.kind, tx, { vault: expected.contract, account: expected.account });
  return refused ?? (movesNothing(expected.kind) ? owesMoreThanItsFee(tx) : null);
}
