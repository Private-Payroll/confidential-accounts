/** Every kind of transaction a fee is paid for: the wallet asks by these names and the service holds each to its own check. */
import { VAULT_CALL_KINDS } from './vault-call-checks.js';

export const FEE_KINDS = [
  ...VAULT_CALL_KINDS,
  'account-call',
  'registry-put',
  'deposit',
  'public-deposit',
  'vault-deploy',
  'account-deploy',
  'creation-step',
  'committee-change',
  'seat'
] as const;
export type FeeKind = (typeof FEE_KINDS)[number];
