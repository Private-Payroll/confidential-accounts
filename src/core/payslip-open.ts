/** Opens a payslip in its payee's own browser with their own key; nothing here sends the key or reaches the network. */
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { readCompanyLabel } from 'midnight-identity/profile/company-label';

import type { AssetId } from './assets.js';
import {
  fromHex,
  type Hex,
  HEX64 as HEX32,
  HEX64 as PAYSLIP_PUBLIC_KEY,
  parseCanonical,
  type Sealed,
  toHex,
  unseal,
  unwrapKey,
  utf8
} from './crypto.js';
import type { WiringName } from './provenance.js';

/** One payslip as the service holds it and hands it back: ciphertext, and the run's own facts beside it, naming nobody. */
export interface SealedPayslip {
  runId: string;
  period: string;
  status: 'draft' | 'proposed' | 'settled';
  settledAt: string | null;
  /** Which ledger wrote the run: only `'chain'` means a chain recorded it, and `null` is never read as a chain's. */
  wiring: WiringName | null;
  wrapped: { ephemeral: Hex } & Sealed;
  slip: Sealed;
  /** What the payment is recorded against on the chain, sealed to the payee; `null` until the run is raised. */
  receipt: { wrapped: { ephemeral: Hex } & Sealed; sealed: Sealed } | null;
}

/**
 * One payee's own nonce and blinding, and the account address and label their payment is recorded at.
 * The payee's device builds the payment's leaf from them and its wallet's address; neither secret leaves the device.
 */
export interface PaymentReceipt {
  runId: string;
  nonce: Hex;
  blinding: Hex;
  /** The address of the account the payment is recorded at. Never a label. */
  company: string | null;
  /** The company's label, or `null` when the receipt names none. Never an address. */
  label: string | null;
  /** The end of the last window the payment can be made in, in Unix seconds, or `null` when the receipt does not say. */
  until: number | null;
}

/** What is inside a payslip once its payee has opened it. */
export interface PayslipContents {
  employeeId: string;
  name: string;
  asset: AssetId;
  amount: bigint;
  period: string;
  paidTo?: unknown;
  /** The label of the company the payee's key was worked out from, sealed with the slip; absent from older slips. */
  issuedBy?: string | null;
}

export interface OpenedPayslip extends Omit<SealedPayslip, 'wrapped' | 'slip' | 'receipt'> {
  payslip: PayslipContents;
  /** The label to name to the wallet to open this slip, as sealed inside it, or `null` when it names none. */
  issuedBy: string | null;
  /** The payee's receipt, its blinding folded with this slip's digest; `null` if none opens or it names another run. */
  receipt: PaymentReceipt | null;
}

/** A payslip's fingerprint: the digest of the exact padded text sealed in it. */
export const payslipDigestOf = (text: string): Hex => toHex(sha256(utf8(text)));

/** The blinding a payment commits: its receipt's blinding folded with its payslip's digest, so no other slip fits. */
export const blindingWithPayslip = (blinding: Hex, digest: Hex): Hex =>
  toHex(hkdf(sha256, fromHex(blinding), fromHex(digest), utf8('payslip-fingerprint'), 32));

/** Refused because the key given does not open the slip; the same words whichever way it failed. */
export class NotYourPayslip extends Error {
  constructor() {
    super('that key cannot open this payslip');
    this.name = 'NotYourPayslip';
  }
}

/**
 * Opens one payslip with the payee's own secret; a slip sealed to somebody else cannot be read here.
 * @throws NotYourPayslip when the key does not open it; TypeError when what was sent is not a payslip.
 */
export function openPayslip(entry: SealedPayslip, wrappingSecret: Hex): OpenedPayslip {
  /* Something with no sealed parts is not a payslip that failed to open. */
  if (!entry || typeof entry !== 'object' || !entry.wrapped || !entry.slip) {
    throw new TypeError('what was sent is not a payslip: it carries no sealed slip.');
  }
  let payslip: PayslipContents;
  let text: string;
  try {
    const slipKey = unwrapKey(entry.wrapped, wrappingSecret);
    /* A slip is sealed padded with spaces after its text, to one length for every slip; reading it ignores them. */
    text = unseal(entry.slip, slipKey);
    payslip = parseCanonical<PayslipContents>(text);
  } catch {
    throw new NotYourPayslip();
  }
  const { wrapped: _w, slip: _s, receipt: sealedReceipt, ...facts } = entry;
  /* Only the label sealed inside the slip is read; one beside it is ignored. A page refuses a slip naming another
   * label, but anybody holding the payee's public key can seal a forged one. */
  const { issuedBy: _beside, ...run } = facts as typeof facts & { issuedBy?: unknown };
  const receipt = openReceipt(sealedReceipt ?? null, entry.runId, wrappingSecret);
  return {
    ...run,
    issuedBy: typeof payslip.issuedBy === 'string' ? payslip.issuedBy.toLowerCase() : null,
    payslip,
    receipt: receipt && { ...receipt, blinding: blindingWithPayslip(receipt.blinding, payslipDigestOf(text)) }
  };
}

/** A receipt's stand-in for the nonce and blinding until the leg is raised, the same length so the two look alike. */
export const NO_LEAF = '0'.repeat(64);

/** A receipt's stand-in for a company address when there is none, the same length as an address. */
export const NO_COMPANY = '0'.repeat(64);

/** A receipt's stand-in for a label when there is none, the same length; the label reader refuses it, so it reads as none. */
export const NO_LABEL = `co_${'0'.repeat(64)}`;

/** How many digits a receipt's window end is padded to, so every receipt is one length whatever its window. */
export const UNTIL_DIGITS = 20;

/** A window end as a receipt carries it. `null` writes the stand-in, all zeros. */
export const untilText = (until: bigint | null): string => {
  const text = (until ?? 0n).toString();
  if (until !== null && (until < 0n || text.length > UNTIL_DIGITS)) {
    throw new Error(`a payment window's end of ${text} seconds cannot be written on a receipt.`);
  }
  return text.padStart(UNTIL_DIGITS, '0');
};

const UNTIL = new RegExp(`^[0-9]{${UNTIL_DIGITS}}$`, 'u');

/** Opens a receipt, or answers `null` when it does not open or names another run; the slip still shows without it. */
export function openReceipt(
  sealed: SealedPayslip['receipt'],
  runId: string,
  wrappingSecret: Hex
): PaymentReceipt | null {
  if (!sealed || !sealed.wrapped || !sealed.sealed) return null;
  try {
    const key = unwrapKey(sealed.wrapped, wrappingSecret);
    const r = parseCanonical<Partial<PaymentReceipt>>(unseal(sealed.sealed, key));
    const nonce = typeof r.nonce === 'string' ? r.nonce.toLowerCase() : '';
    const blinding = typeof r.blinding === 'string' ? r.blinding.toLowerCase() : '';
    const named = typeof r.company === 'string' ? r.company.toLowerCase() : null;
    const company = named === NO_COMPANY ? null : named;
    /* A label that is not one - the stand-in among them - reads as none. */
    const label = readCompanyLabel((r as { label?: unknown }).label);
    if (r.runId !== runId || !HEX32.test(nonce) || !HEX32.test(blinding)) return null;
    /* The stand-in a slip carries until its leg is raised: it names no payment. */
    if (nonce === NO_LEAF || blinding === NO_LEAF) return null;
    if (company !== null && !HEX32.test(company)) return null;
    const written = (r as { until?: unknown }).until;
    const until = typeof written === 'string' && UNTIL.test(written) && /[1-9]/u.test(written) ? Number(written) : null;
    return { runId, nonce, blinding, company, label, until };
  } catch {
    return null;
  }
}

/** The public half of a payslip secret. */
export const payslipPublicKeyOf = (wrappingSecret: Hex): Hex => toHex(x25519.getPublicKey(fromHex(wrappingSecret)));

export { PAYSLIP_PUBLIC_KEY };
