/** Who may be left out when a vault's record is sealed again: a signer the company removed, and nobody else. */
import type { PoolSigner, SealedPoolStore } from './vault-pool.js';

/** Refuses a write that would drop a signer the record is wrapped for: a fresh seal wraps only to the list handed to
 * it, so the write would succeed and end their access. */
export const assertNoSignerWouldLoseAccess = (
  wrappedFor: readonly string[],
  willWrapTo: readonly string[],
  /** What is being written, as the sentence names it. */
  record = 'this pool'
): void => {
  const to = new Set(willWrapTo);
  const dropped = [...new Set(wrappedFor)].filter((id) => !to.has(id));
  if (dropped.length === 0) return;
  throw new Error(
    `${record} is readable by ${dropped.length} signer(s) this write would leave out (${dropped.join(', ')}), and ` +
      "their access to the record of this vault's money would end. Nothing is written, and nothing is lost by stopping " +
      'here. What resolves it: read the company again. A signer who was removed is left out once the network shows ' +
      'their seat gone, and nobody else is.'
  );
};

/** The same refusal, asked by every writer of a vault's records before it seals: a signer the account holds no seat for
 * any more is left out, since the company took their access away when it removed them. */
export const assertNoSeatLosesAccess = async (
  store: Pick<SealedPoolStore, 'offTheAccount'>,
  wrappedFor: readonly string[],
  to: readonly PoolSigner[],
  record?: string
): Promise<void> => {
  const ids = to.map((s) => s.id);
  const dropped = wrappedFor.filter((id) => !ids.includes(id));
  const gone = dropped.length === 0 ? [] : ((await store.offTheAccount?.(dropped)) ?? []);
  assertNoSignerWouldLoseAccess(
    wrappedFor.filter((id) => !gone.includes(id)),
    ids,
    record
  );
};
