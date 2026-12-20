/** What one payment from a vault carries, and the run, path and nonce secret its circuit is handed, each checked first. */
import type { ImpureCircuits } from '../../contracts/managed-vault/contract/index.js';
import { type Hex, HEX64 } from '../core/crypto.js';
import { fromHex } from '../core/crypto.js';
import type { SignerRef } from '../core/ledger.js';
import type { NoteEvents } from './note-index.js';
import type { Payee } from './payee-address.js';
import { PAYOUT_TREE_DEPTH, type SumStep } from './payout-tree.js';
import type { VaultPaid } from './vault-call-results.js';

/** One payment, exactly as `PayrollRun.payeeArgs` hands it over. */
export interface VaultPayment {
  proposal: Hex;
  root: Hex;
  payees: bigint;
  opensAt: bigint;
  closesAt: bigint;
  salt: Hex;
  /** One decoded address: its kind picks the circuit, since a public send to a shielded coin key loses the money,
   * and a shielded one keeps the encryption key the payee's wallet finds the coin by beside the coin key it pays. */
  payee: Payee;
  token: Hex;
  amount: bigint;
  blinding: Hex;
  nonce: Hex;
  /** The vault the approved run names, this one or the company-wide name; the account recomputes the proposal from it. */
  runVault: Hex;
  /** The approvals the run was raised with. Part of what the proposal commits to. */
  required: bigint;
  /** The asset the run's root commits to, exactly as the run was built with it. */
  asset: Hex;
  /** The payee's path in the run's sum tree, leaf to root, from which the account rebuilds the root with this payment. */
  path: readonly SumStep[];
}

/** One payment out of an approved run: everything it needs arrives as arguments, so whoever proves it pays the same run. */
export interface PaysFromAVault {
  payout(
    vaultAddress: string,
    p: VaultPayment,
    by: SignerRef,
    events?: NoteEvents,
    nonceSecret?: Hex
  ): Promise<VaultPaid>;
}

const isSumStep = (s: unknown): s is SumStep =>
  typeof s === 'object' &&
  s !== null &&
  'sibling' in s &&
  typeof s.sibling === 'bigint' &&
  'siblingSum' in s &&
  typeof s.siblingSum === 'bigint' &&
  'goesLeft' in s &&
  typeof s.goesLeft === 'boolean';

/**
 * The run as both payment circuits take it, so the two kinds cannot read one approved run differently.
 * @throws Error before anything is proved, for a path of the wrong length or a step that is not a node, a sum and a side.
 */
export const runArgOf = (p: VaultPayment) => {
  const path: readonly unknown[] = p.path;
  if (!Array.isArray(path) || path.length !== PAYOUT_TREE_DEPTH) {
    throw new Error(
      `a payee's path in the run's sum tree has ${PAYOUT_TREE_DEPTH} steps, and this payment's has ` +
        `${Array.isArray(path) ? path.length : 'none'}. Nothing is proved or paid. Pay with the ` +
        'path the run itself gives for this payee.'
    );
  }
  return {
    terms: {
      proposal: fromHex(p.proposal),
      runVault: fromHex(p.runVault),
      root: fromHex(p.root),
      payees: p.payees,
      opensAt: p.opensAt,
      closesAt: p.closesAt,
      required: p.required,
      salt: fromHex(p.salt)
    },
    nonce: fromHex(p.nonce),
    asset: fromHex(p.asset),
    path: path.map((step, level) => {
      if (!isSumStep(step)) {
        throw new Error(
          `step ${level} of this payee's path is not a node, a sum and a side. Nothing is proved or ` +
            'paid. Pay with the path the run itself gives for this payee.'
        );
      }
      return { sibling: step.sibling, siblingSum: step.siblingSum, goesLeft: step.goesLeft };
    })
  } satisfies Parameters<ImpureCircuits<unknown>['payout']>[1];
};

/**
 * The vault's current nonce secret, which every coin of a private payment takes its nonce from, checked for shape only.
 * @throws Error before a note is chosen, when it is absent, not 32 bytes, or all zeros.
 */
export const nonceSecretFor = (secret: Hex | undefined): Uint8Array => {
  if (secret === undefined) {
    throw new Error(
      "a private payment makes its coins under the vault's current nonce secret, and none was " +
        "given. Nothing is proved or paid. Open the company's nonce secret for this vault and " +
        'pay again with it.'
    );
  }
  if (!HEX64.test(secret) || /^0+$/u.test(secret)) {
    throw new Error(
      'the nonce secret given for this payment is not a 32-byte secret. Nothing is proved or paid. ' +
        "Open the company's nonce secret for this vault and pay again with it."
    );
  }
  return fromHex(secret);
};
