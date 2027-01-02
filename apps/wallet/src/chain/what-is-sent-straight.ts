/**
 * Checks a transaction before this wallet sends it to the chain: that it is the one call, deploy, committee change,
 * deposit or payment it is said to be, and nothing more.
 */
import {
  bare,
  type DeployVerdict,
  readAccountDeploy,
  type SubmittedTransaction
} from 'vaults-core/midnight/account-deploy.js';
import {
  readVaultDeploy,
  refusalForCommitteeChange,
  refusalForCreationInsert
} from 'vaults-core/wiring/deploy-and-handover-submission.js';
import { refusalForDeposit, refusalForPublicDeposit } from 'vaults-core/wiring/deposit-submission.js';
import { registryPutRefusal } from 'vaults-core/wiring/registry-call-checks.js';
import { isVaultCallKind, movesNothing, vaultCallRefusal } from 'vaults-core/wiring/vault-call-checks.js';
import {
  balancedIn,
  callsAloneIn,
  type MoreThanCalls,
  segmentsOf
} from 'vaults-core/wiring/what-a-transaction-carries.js';
import { type ChainCall } from 'vaults-web-shared/hand-over.js';

/** Why the call owes or leaves over a token that is not its DUST fee, or null when it does not. */
const owesMoreThanItsFee = (tx: SubmittedTransaction): string | null =>
  balancedIn(tx, segmentsOf(tx, true)) ? null : 'it owes or leaves over money that is not its fee';

/** How the refusal words each thing a transaction does besides calling a contract. */
const DOES_MORE: Readonly<Record<MoreThanCalls, string>> = {
  'public-money': 'it moves public money',
  dust: 'it already spends or registers DUST',
  'private-coins': 'it spends or makes a coin',
  'not-a-call': 'it does something other than call a contract'
};

/**
 * Why this is not one call to `circuit` on the contract at `account` that moves no coin, or null when it is. It is read
 * from the proven call, before the wallet adds its fee. `to` names the contract in the refusal.
 */
export function notOneCallRefusal(
  tx: SubmittedTransaction,
  account: string,
  circuit: string,
  to = "the company's account"
): string | null {
  const calls = callsAloneIn(tx);
  if (typeof calls === 'string') return DOES_MORE[calls];
  const [call, ...more] = calls;
  if (call === undefined || more.length > 0) return `it makes ${calls.length} calls, and this step makes one`;
  const [address, called] = call.split('/');
  if (address !== bare(account)) return `it calls another contract than ${to}`;
  if (called !== circuit) return `it calls "${called}", and this step calls "${circuit}"`;
  return owesMoreThanItsFee(tx);
}

/**
 * The kinds that arrive already finished: money this wallet signed for, and a payment out of a vault whose exact bytes
 * are saved.
 */
const FINISHED: readonly ChainCall['kind'][] = ['deposit', 'public-deposit', 'payout', 'merge'];

/** Whether this kind reaches the send finished already, rather than only proven. */
export const arrivesFinished = (expected: ChainCall): boolean => FINISHED.includes(expected.kind);

const refusalIn = (verdict: DeployVerdict): string | null => ('refusal' in verdict ? verdict.refusal : null);

/**
 * Why the transaction is not what `expected` says, or null when it is. Each kind gets the same check the fee payer's
 * service makes.
 */
export function notWhatIsSentRefusal(tx: SubmittedTransaction, expected: ChainCall): string | null {
  switch (expected.kind) {
    case 'account-call':
      return notOneCallRefusal(tx, expected.contract, expected.circuit);
    case 'registry-put':
      return registryPutRefusal(tx, expected.contract) ?? owesMoreThanItsFee(tx);
    case 'account-deploy':
      return refusalIn(readAccountDeploy(tx, expected.expect));
    case 'creation-step':
      return refusalForCreationInsert(tx, expected.expect);
    case 'vault-deploy':
      return refusalIn(readVaultDeploy(tx, expected.expect));
    case 'committee-change':
      return refusalForCommitteeChange(tx, expected.expect);
    case 'deposit':
      return expected.account === undefined
        ? 'it names no company account for the vault'
        : refusalForDeposit(tx, { vault: expected.contract, account: expected.account });
    case 'public-deposit':
      return refusalForPublicDeposit(tx, { vault: expected.contract, ...expected.expect });
    default: {
      if (!isVaultCallKind(expected.kind)) return 'it is not a kind of call this wallet sends';
      const refused = vaultCallRefusal(expected.kind, tx, { vault: expected.contract, account: expected.account });
      return refused ?? (movesNothing(expected.kind) ? owesMoreThanItsFee(tx) : null);
    }
  }
}
