/** What each kind of vault call must look like, in one table, checked before its fee is paid or the wallet sends it. */
import type { SubmittedTransaction } from '../midnight/account-deploy.js';
import { refusalForSecretCopy, refusalForSetNonceSecret } from './calls-moving-nothing.js';
import { refusalForMerge, refusalForPayout, refusalForPublicPayout } from './payout-submission.js';
import { refusalForRetire } from './vault-retire-submission.js';

/** One kind of vault call: whether it moves no coin, and its check, which reads the company's account where `account` is set. */
interface VaultCallRule {
  readonly movesNothing: boolean;
  readonly check: (tx: SubmittedTransaction, vault: string, account: string) => string | null;
  readonly account: boolean;
}

const RULES = {
  'vault-retire': {
    movesNothing: true,
    account: true,
    check: (tx, vault, account) => refusalForRetire(tx, { vault, account })
  },
  'vault-secret': {
    movesNothing: true,
    account: true,
    check: (tx, vault, account) => refusalForSetNonceSecret(tx, { vault, account })
  },
  'vault-copy': { movesNothing: true, account: false, check: (tx, vault) => refusalForSecretCopy(tx, { vault }) },
  payout: {
    movesNothing: false,
    account: true,
    check: (tx, vault, account) => refusalForPayout(tx, { vault, account })
  },
  merge: { movesNothing: false, account: false, check: (tx, vault) => refusalForMerge(tx, { vault }) },
  'public-payout': {
    movesNothing: false,
    account: true,
    check: (tx, vault, account) => refusalForPublicPayout(tx, { vault, account })
  }
} as const satisfies Record<string, VaultCallRule>;

/** The kinds of call to one of the company's vaults that are paid for. */
export type VaultCallKind = keyof typeof RULES;

/** Those kinds, listed as the table holds them. */
export const VAULT_CALL_KINDS = [
  'vault-retire',
  'vault-secret',
  'vault-copy',
  'payout',
  'merge',
  'public-payout'
] as const satisfies readonly VaultCallKind[];

/** Whether `kind` names one of the vault calls the table holds. */
export const isVaultCallKind = (kind: string): kind is VaultCallKind =>
  Object.prototype.hasOwnProperty.call(RULES, kind);

/** Whether a kind of vault call moves no coin at all; every other kind moves only the vault's own coins. */
export const movesNothing = (kind: VaultCallKind): boolean => RULES[kind].movesNothing;

/** Why `tx` is not this kind of call of `vault` under the company's `account`, or null when it is. */
export function vaultCallRefusal(
  kind: VaultCallKind,
  tx: SubmittedTransaction,
  at: { readonly vault: string; readonly account: string | undefined }
): string | null {
  const rule: VaultCallRule = RULES[kind];
  if (rule.account && at.account === undefined) return 'it names no account for the vault it calls';
  return rule.check(tx, at.vault, at.account ?? '');
}
