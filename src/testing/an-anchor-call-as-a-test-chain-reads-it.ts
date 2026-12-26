import type { Hex } from 'vaults-core/core/crypto.js';
import { bodyField, bodyString } from 'vaults-core/testing/answer-body.js';

/** The anchor call a test's worker builds (`anchorSentInATest`), as a test chain moves on with it. */
export interface AnchorCallSent {
  readonly previous: Hex;
  readonly batch: Hex;
  readonly held: { readonly approvals: number; readonly signerRoot: Hex };
  readonly tag: Hex;
}

/** The anchor call a sent transaction carries; throws when the transaction is not one. */
export const anchorCallOf = (tx: string): AnchorCallSent => {
  const call: unknown = JSON.parse(Buffer.from(tx, 'base64').toString('utf8'));
  const held = bodyField(call, 'held');
  const approvals = bodyField(held, 'approvals');
  if (typeof approvals !== 'number') throw new Error('the transaction names no approvals in its holders');
  return {
    previous: bodyString(call, 'previous'),
    batch: bodyString(call, 'batch'),
    held: { approvals, signerRoot: bodyString(held, 'signerRoot') },
    tag: bodyString(call, 'tag')
  };
};
