/** A refusal of the network as it is told onward, and what its code says. It loads nothing of the wallet SDK. */

/** The node's code for a call that does not run on the contract as it stands now, its gas included. */
const CALL_NO_LONGER_RUNS = 104;
/**
 * The node's codes for a proof that does not hold: a contract call's proof, and a private coin's. The proof of the DUST
 * fee has its own code, `DUST_SPEND_PROOF_REFUSED`.
 */
const PROOFS_NOT_VALID: readonly (number | null)[] = [115, 235];
/** The node's code for a DUST spend proof that does not verify against the network's DUST state. */
export const DUST_SPEND_PROOF_REFUSED = 170;
/** The node's code for a DUST spend whose DUST is spent already. */
export const DUST_DOUBLE_SPEND = 196;
/**
 * The network's refusal of a transaction no block holds. `at-the-door`: the node never took it in, so it never
 * travelled. `later`: the node had taken it in, so another node may still hold it and a block may yet carry it.
 */
export interface PoolRefusal {
  readonly when: 'at-the-door' | 'later';
  /** The node's custom code, when it gave one. */
  readonly custom: number | null;
  readonly text: string;
}

/** Whether a refusal says the DUST offered for the fee was spent already, or proved against a view of it now stale. */
export const dustWasJustUsed = (refusal: Pick<PoolRefusal, 'custom'>): boolean =>
  refusal.custom === DUST_SPEND_PROOF_REFUSED || refusal.custom === DUST_DOUBLE_SPEND;

/** Whether the node said at its door that a proof the call was made with does not hold. No fee changes that proof, so the
 * same bytes are refused however often and by whomever they are sent. */
export const proofNotValid = (refusal: Pick<PoolRefusal, 'when' | 'custom'>): boolean =>
  refusal.when === 'at-the-door' && PROOFS_NOT_VALID.includes(refusal.custom);

/** Whether a refusal says the contract changed after the call was made, so it must be made again. */
export const callNoLongerRuns = (refusal: Pick<PoolRefusal, 'custom'>): boolean =>
  refusal.custom === CALL_NO_LONGER_RUNS;
