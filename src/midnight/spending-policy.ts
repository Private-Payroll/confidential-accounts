/** A vault's spending policy as a signer's device works it out, through the contract's own circuits only. */
import { pureCircuits } from '../../contracts/managed/contract/index.js';
import type { PolicyOpening } from '../../contracts/src/witnesses.js';
import { fromHex, type Hex, toHex } from '../core/crypto.js';
import { periodOf, periodWindowOf, POLICY_BANDS, refuseAnUnusablePolicy } from './spending-policy-record.js';

export type { PolicyBand, PolicyOpening } from '../../contracts/src/witnesses.js';

// Re-exported for the devices that load the contract; a page that loads none reads them from the record module.
export { periodOf, periodWindowOf, POLICY_BANDS, refuseAnUnusablePolicy };

/** What the chain stores for a policy: its terms committed under its blinding. */
export const policyCommitmentOf = (policy: PolicyOpening): Hex => {
  refuseAnUnusablePolicy(policy);
  return toHex(pureCircuits.policyCommitmentOf(policy));
};

/** What signers approve to set `vault`'s policy for the token whose blinded key is `assetKey`. */
export const setPolicyPayloadOf = (vault: Hex, assetKey: Hex, commitment: Hex): Hex =>
  toHex(pureCircuits.setPolicyPayload(fromHex(vault), fromHex(assetKey), fromHex(commitment)));

/** Where the chain keeps `vault`'s policy for the token whose blinded key is `assetKey`. */
export const policyKeyOf = (vault: Hex, assetKey: Hex): Hex =>
  toHex(pureCircuits.policyKeyOf(fromHex(vault), fromHex(assetKey)));

/** Where the chain keeps the marker that `vault` is under a spending policy. */
export const policyOnKeyOf = (vault: Hex): Hex => toHex(pureCircuits.policyOnKeyOf(fromHex(vault)));

/** The key in the account's per-vault thresholds that holds the approvals a policy change needs. */
export const policyBarKey = (): Hex => toHex(pureCircuits.policyBarKey());

/**
 * The approvals a run of `total` needs under `policy`: the first band whose ceiling it fits.
 * @throws for a total above every band, which `clearRun` refuses to charge.
 */
export const requiredFor = (policy: PolicyOpening, total: bigint): bigint => {
  refuseAnUnusablePolicy(policy);
  return pureCircuits.bandApprovals(policy.terms.bands, total);
};

/** Where the chain keeps what `vault` has been charged in `period` under this policy. */
export const periodKeyOf = (policyKey: Hex, commitment: Hex, period: bigint): Hex =>
  toHex(pureCircuits.periodKeyOf(fromHex(policyKey), fromHex(commitment), period));
