/**
 * Whether two governance changes are the same change: one kind, over the same seat, vault, key, commitment or head, at
 * the same number; it imports nothing at run time, so the page can compare changes without the call builder.
 */
import type { RoundChangeOnTheWire } from './governed-call-builder.js';

const same = (a: unknown, b: unknown): boolean => String(a).toLowerCase() === String(b).toLowerCase();
const atLeastOne = (value: unknown): bigint | null =>
  typeof value === 'string' && /^[0-9]+$/u.test(value) && BigInt(value) >= 1n ? BigInt(value) : null;
const sameNumber = (a: unknown, b: unknown): boolean => {
  const x = atLeastOne(a);
  return x !== null && x === atLeastOne(b);
};

/** A removal's or an invitation's new threshold: none and 0 both keep the one in force; anything else must be a whole number to be the same. */
const removalThreshold = (value: unknown): bigint | null =>
  value === undefined ? 0n : typeof value === 'string' && /^[0-9]+$/u.test(value) ? BigInt(value) : null;
const sameRemovalThreshold = (a: unknown, b: unknown): boolean => {
  const x = removalThreshold(a);
  return x !== null && x === removalThreshold(b);
};

export const sameGovernance = (a: RoundChangeOnTheWire, b: RoundChangeOnTheWire): boolean => {
  switch (a.kind) {
    case 'add-signer':
      return (
        b.kind === a.kind &&
        same(a.address, b.address) &&
        same(a.scope, b.scope) &&
        sameRemovalThreshold(a.threshold, b.threshold)
      );
    case 'remove-signer':
      return (
        b.kind === a.kind &&
        same(a.leaf, b.leaf) &&
        sameRemovalThreshold(a.threshold, b.threshold) &&
        same(a.retirement, b.retirement)
      );
    case 'vault-threshold':
      return b.kind === a.kind && same(a.vault, b.vault) && sameNumber(a.threshold, b.threshold);
    case 'adopt-vault':
    case 'retire-vault':
      return b.kind === a.kind && same(a.vault, b.vault);
    case 'pay-key':
      return b.kind === a.kind && same(a.commitment, b.commitment);
    case 'spending-policy':
      return (
        b.kind === a.kind && same(a.vault, b.vault) && same(a.assetKey, b.assetKey) && same(a.commitment, b.commitment)
      );
    case 'policy-bar':
      return b.kind === a.kind && sameNumber(a.bar, b.bar);
    case 'threshold':
      return b.kind === a.kind && sameNumber(a.threshold, b.threshold);
    case 'recover-anchor':
      return (
        b.kind === a.kind &&
        same(a.resumesFrom, b.resumesFrom) &&
        sameNumber(a.latest, b.latest) &&
        same(a.lastRecovery, b.lastRecovery) &&
        same(a.batch, b.batch)
      );
  }
};
