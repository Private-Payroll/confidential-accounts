import { vaultNoteCommitment } from 'vaults-core/midnight/note-index.js';
import type { PrivatePaymentOnTheWire } from 'vaults-core/midnight/private-payment-wire.js';

import {
  aPrivatePaymentOut,
  ownOnChain,
  paymentEvents,
  type TestView,
  VAULT,
  type VaultCallsTaken
} from './vault-operation.test-support.js';

export const aPrivatePaymentWithMerges = () => {
  const { wrapping, signers, TOKEN, PAID_IN, NOTE, CHANGE, NOW, order, setUp, landsWhenSent } = aPrivatePaymentOut();

  /** The notes a test's view says the chain holds. */
  const chainNotesOf = (v: TestView): readonly string[] => {
    if (v.notes === undefined) throw new Error('this view names no notes');
    return v.notes;
  };
  const heldChange = `h${CHANGE.nonce.slice(1)}`;
  const second = (over: Partial<PrivatePaymentOnTheWire> = {}) => {
    const o = order({}, { index: 1, amount: '100', leaf: '1d'.repeat(32), ...over });
    return { order: { ...o.order, payments: [o.payment] }, payment: o.payment };
  };

  /* ---------------------------------------------------------------- a merge of the vault's own notes */
  const A = { nonce: '02'.repeat(32), token: TOKEN, value: 120n, createdIn: '0e'.repeat(32) };
  const B = { nonce: '03'.repeat(32), token: TOKEN, value: 100n, createdIn: '0f'.repeat(32) };
  const MERGED = { nonce: 'e7'.repeat(32), token: TOKEN, value: 220n };
  const MERGED_IN = 'dc'.repeat(32);
  const wireNote = (n: { nonce: string; token: string; value: bigint }) => ({
    nonce: n.nonce,
    token: n.token,
    value: n.value.toString()
  });
  /** A merge's own events: its notes in, and one coin out, kept by the vault; nobody paid. */
  const eventsOfAMerge = async (hash: string, kept = MERGED, payingSomebody = false) => [
    { transactionHash: hash, details: { tag: 'zswapInput' } },
    ...(payingSomebody
      ? [{ transactionHash: hash, details: { tag: 'zswapOutput', commitment: 'f0'.repeat(32), mtIndex: '11' } }]
      : []),
    {
      transactionHash: hash,
      details: {
        tag: 'zswapOutput',
        commitment: await vaultNoteCommitment(kept, VAULT),
        contract: VAULT,
        mtIndex: '13'
      }
    }
  ];
  const mergeLandsWhenSent = (payingSomebody = false): Pick<VaultCallsTaken, 'merge'> => ({
    merge: async () => {
      paymentEvents.set(MERGED_IN, await eventsOfAMerge(MERGED_IN, MERGED, payingSomebody));
      ownOnChain.set('M', { of: 'landed', transactionHash: MERGED_IN });
    }
  });
  const twoNotes = () => setUp([B, A], [`h${A.nonce.slice(1)}`, `h${B.nonce.slice(1)}`]);
  return {
    wrapping,
    signers,
    TOKEN,
    PAID_IN,
    NOTE,
    CHANGE,
    NOW,
    order,
    setUp,
    landsWhenSent,
    heldChange,
    chainNotesOf,
    second,
    A,
    B,
    MERGED,
    MERGED_IN,
    wireNote,
    eventsOfAMerge,
    mergeLandsWhenSent,
    twoNotes
  };
};
