/** The simulated proof system proves only a statement its witness makes true, every amount compared as a bigint. */
import { describe, expect, it } from 'vitest';

import { SimulatedProofSystem } from './proof-system.js';

const REFUSED = /proof refused: statement is false/u;

describe('A SIMULATED PROOF IS MADE ONLY FOR A TRUE STATEMENT', () => {
  it('A BALANCE, A TOTAL AND A PAYMENT ARE PROVEN AS THEIR WITNESS HOLDS THEM, AND REFUSED OTHERWISE', async () => {
    const proofs = new SimulatedProofSystem();
    const big = 2n ** 60n;
    const proof = await proofs.prove('balance-at-least', { threshold: String(big) }, { balance: big });
    expect(await proofs.verify('balance-at-least', { threshold: String(big) }, proof)).toBe(true);
    /* RED WHEN: an amount past 2^53 is compared as a number, so a balance one short proves. */
    await expect(proofs.prove('balance-at-least', { threshold: big }, { balance: big - 1n })).rejects.toThrow(REFUSED);
    /* RED WHEN: a threshold that is no amount at all is read as one. */
    await expect(proofs.prove('balance-at-least', { threshold: {} }, { balance: big })).rejects.toThrow(REFUSED);
    await expect(proofs.prove('balance-at-least', { threshold: 1n }, null)).rejects.toThrow(REFUSED);
    expect(typeof (await proofs.prove('payroll-total', { total: 5n, headcount: 2 }, { amounts: [2n, 3n] }))).toBe(
      'string'
    );
    /* RED WHEN: the total is not held to the sum of the amounts the witness lists. */
    await expect(proofs.prove('payroll-total', { total: 6n, headcount: 2 }, { amounts: [2n, 3n] })).rejects.toThrow(
      REFUSED
    );
    const paid = { employeeId: 'emp_1', amount: 7n, asset: 'TEST', period: '2026-11' };
    expect(typeof (await proofs.prove('payment-record', { ...paid, amount: '7' }, paid))).toBe('string');
    /* RED WHEN: a payment's witness is not held to the period the statement names. */
    await expect(proofs.prove('payment-record', { ...paid, period: '2026-12' }, paid)).rejects.toThrow(REFUSED);
  });
});
