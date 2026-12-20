/** What a vault's payments, notes and new coins commit to, read from the compiled vault's own circuits. */
import { describe, expect, it } from 'vitest';

import { pureCircuits as V } from '../managed-vault/contract/index.js';

const bytes = (n: number) => new Uint8Array(32).fill(n);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

const PAYEE = bytes(0x0a);
const OTHER_PAYEE = bytes(0x0b);
const TOKEN = bytes(0x9b);
const BLINDING = bytes(0x44);

describe('what a payment approves', () => {
  it('A PRIVATE PAYMENT NAMES ITS PAYEE AND ITS AMOUNT: either changed is another payment', () => {
    const approved = hex(V.payoutDetails(PAYEE, TOKEN, 100n, BLINDING));
    /* RED WHEN the details leave out who is paid, so an approval for one payee pays another. */
    expect(hex(V.payoutDetails(OTHER_PAYEE, TOKEN, 100n, BLINDING))).not.toBe(approved);
    /* RED WHEN the details leave out the amount, so an approval for one amount pays another. */
    expect(hex(V.payoutDetails(PAYEE, TOKEN, 101n, BLINDING))).not.toBe(approved);
  });

  it('A PUBLIC PAYMENT NAMES ITS PAYEE AND ITS AMOUNT: either changed is another payment', () => {
    const approved = hex(V.unshieldedPayoutDetails(PAYEE, TOKEN, 100n, BLINDING));
    /* RED WHEN the public details leave out who is paid. */
    expect(hex(V.unshieldedPayoutDetails(OTHER_PAYEE, TOKEN, 100n, BLINDING))).not.toBe(approved);
    /* RED WHEN the public details leave out the amount. */
    expect(hex(V.unshieldedPayoutDetails(PAYEE, TOKEN, 101n, BLINDING))).not.toBe(approved);
  });

  it('AN APPROVAL FOR PRIVATE MONEY IS NOT AN APPROVAL FOR PUBLIC MONEY, for the same payee and amount', () => {
    /* RED WHEN the public details drop their tag, so a private payment's approval settles a public one. */
    expect(hex(V.unshieldedPayoutDetails(PAYEE, TOKEN, 100n, BLINDING))).not.toBe(
      hex(V.payoutDetails(PAYEE, TOKEN, 100n, BLINDING))
    );
  });
});

describe('what a vault records for its notes and the coins it makes', () => {
  const coin = { nonce: bytes(0x71), color: TOKEN, value: 100n };

  it('TWO VAULTS HOLDING THE SAME COIN RECORD DIFFERENT COMMITMENTS', () => {
    const held = (vault: Uint8Array) => hex(V.heldCommitmentOf(coin, V.noteBlindingOf(vault, coin)));
    /* RED WHEN a held note's commitment ignores its blinding, so one coin's record links two vaults. */
    expect(held(bytes(0x01))).not.toBe(held(bytes(0x02)));
  });

  it("A NEW COIN'S NONCE TAKES THE VAULT'S SECRET, so the public nullifier alone does not rebuild it", () => {
    const spent = bytes(0x61);
    /* RED WHEN the nonce is made from the tag and the nullifier only, which anyone reading the chain holds. */
    expect(hex(V.freshNonceOf(V.payeeNonceTag(), bytes(0x51), spent))).not.toBe(
      hex(V.freshNonceOf(V.payeeNonceTag(), bytes(0x52), spent))
    );
  });
});
