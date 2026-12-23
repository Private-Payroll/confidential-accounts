/** What a deployment must hold before it can write to the chain, in one place, with a refusal naming each piece it lacks;
 * a deployment built only to watch holds none, and that is the ordinary case. */
import type { CompiledAccount } from 'vaults-core/midnight/compiled-account.js';
import type { FeeSponsor } from 'vaults-core/midnight/ledger.js';
import type { MaintenanceAuthorityChoice } from 'vaults-core/midnight/partial-contract.js';
import type { CustomerWallet } from 'vaults-core/midnight/providers.js';

/** The five, whole: every field is present or the object does not exist, as four of five can only fail later. */
export interface WriteCapability {
  /** Who may change which proofs the contract accepts, chosen and never sampled; validated when deploying. */
  readonly maintenanceAuthority: MaintenanceAuthorityChoice;
  /** The compiled contract with its keys: every write is proved against it, while a read needs none of it. */
  readonly compiled: CompiledAccount;
  /** Balances and signs the legs the company owns, and lets go of what it booked when nothing was submitted. */
  readonly customer: CustomerWallet;
  /** Balances the fee and submits. The only spend authority in the system. */
  readonly sponsor: FeeSponsor;
  /** Unlocks the private state store at rest; a function, so the secret is not held in configuration for the process's life. */
  readonly storagePassword: () => Promise<string>;
}

/** The five, by the name a person would use for each. Order is acquisition order. */
export const WRITE_PARTS = [
  'maintenanceAuthority',
  'circuits',
  'customerWallet',
  'feePayer',
  'privateStateKey'
] as const;

export type WritePart = (typeof WRITE_PARTS)[number];

/* Each sentence names the state that would resolve it, not a thing to type: it is read in a health route, a log or a
   console alike. */
const WHAT_IS_MISSING: Record<WritePart, string> = {
  maintenanceAuthority:
    'no maintenance authority has been chosen for this deployment, and one is never ' +
    'sampled: it decides who may change which proofs a contract accepts, which is a ' +
    'decision rather than a setting',
  circuits:
    'the compiled contract this build proves against is not present, so nothing can be ' +
    'proved here even though reading works',
  customerWallet: 'no wallet is wired to balance the parts of a transaction the company itself owns',
  feePayer: 'nothing is wired to pay the transaction fee, so there is nothing to pay it with',
  privateStateKey:
    "no key is wired to unlock this deployment's private state store, and a write is " +
    'the only thing that needs it opened'
};

/**
 * The sentence to refuse a write with, over plain booleans so the refusal can be reached without a funded wallet.
 * @returns the refusal, or `null` when the deployment holds all five.
 */
export function refusalForMissingWrite(present: Readonly<Record<WritePart, boolean>>): string | null {
  const missing = WRITE_PARTS.filter((p) => !present[p]);
  if (missing.length === 0) return null;

  const reasons = missing.map((p) => WHAT_IS_MISSING[p]);
  const listed =
    reasons.length === 1 ? reasons[0] : reasons.slice(0, -1).join('; ') + '; and ' + reasons[reasons.length - 1];

  return (
    `this deployment can read the chain and cannot write to it: ${listed}. ` +
    'Reading an account, its balances and its open rounds works; opening a company, ' +
    'raising, approving, cancelling and changing signers or thresholds do not.'
  );
}

/** The same question asked of a capability; `undefined`, a deployment built to watch, is refused naming all five. */
export function refusalForCapability(capability: WriteCapability | undefined): string | null {
  if (!capability) {
    return refusalForMissingWrite({
      maintenanceAuthority: false,
      circuits: false,
      customerWallet: false,
      feePayer: false,
      privateStateKey: false
    });
  }
  /* The two with spend authority are checked for the methods a write calls, as an empty object is truthy and would fail
     only once a transaction was being paid for. */
  const has = (o: unknown, ...members: string[]): boolean =>
    (typeof o === 'object' || typeof o === 'function') &&
    o !== null &&
    members.every((m) => typeof Reflect.get(o, m) === 'function');

  return refusalForMissingWrite({
    maintenanceAuthority: !!capability.maintenanceAuthority,
    circuits: capability.compiled !== undefined && capability.compiled !== null,
    customerWallet: has(capability.customer, 'balanceOwnLegs', 'coinPublicKey', 'encryptionPublicKey', 'release'),
    feePayer: has(capability.sponsor, 'addFeeAndFinalise', 'submit', 'capacity', 'release', 'payingFor'),
    privateStateKey: typeof capability.storagePassword === 'function'
  });
}
