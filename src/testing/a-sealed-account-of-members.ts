import type { SealedAccount } from '../core/types.js';

/** A company's sealed account as a store holds it, naming `memberUserIds` as its members; `over` says anything more. */
export const aSealedAccount = (
  id: string,
  memberUserIds: string[],
  over: Partial<SealedAccount> = {}
): SealedAccount => ({
  id,
  createdAt: '',
  keyEpoch: 0,
  signerCount: memberUserIds.length,
  memberUserIds,
  pendingSigners: [],
  wrappedKeys: [],
  inboxPublicKey: '00'.repeat(32),
  sealedPolicy: { iv: '', tag: '', body: '' },
  ...over
});
