/** Money on its way from one seat is found again at the person's next one, after their role changed. */
import { testBrowser } from 'midnight-identity/store/browser-store.test-support';
import type { Hex } from 'vaults-core/core/crypto.js';
import { expect, it } from 'vitest';

import { oneOffsRaised } from './one-off-under-way.js';
import { depositsInFlight } from './private-deposit-in-flight.js';
import { recordsHere } from './testing/records-here.js';
import { deviceSignerFrom } from './vault-page-doors.js';
import { paymentsInFlight } from './vault-payment-in-flight.js';

const VAULT = 'ab'.repeat(32) as Hex;
const COMPANY_KEY = '7c'.repeat(32) as Hex;

it('a deposit, a payment and a one-off left at one seat are found at the next, which has another leaf', async () => {
  const browser = testBrowser();
  const at = (leaf: string) => {
    const [records, me] = [recordsHere(browser), deviceSignerFrom(leaf.repeat(32), COMPANY_KEY)];
    return [depositsInFlight(records, me), paymentsInFlight(records, me), oneOffsRaised(records, me)] as const;
  };
  const coin = { nonce: '5e'.repeat(32), token: '9d'.repeat(32), value: '7' };
  const [deposits, payments, oneOffs] = at('a1');
  await deposits.claim(VAULT, { coin, recordedAt: 1 });
  await payments.claim(VAULT, { spent: coin, amount: '7', change: null, recordedAt: 1 });
  await oneOffs.claim(VAULT, { id: 'prop_1', chainId: 'c1', createdAt: '', closesAt: '9' });
  const [nextDeposits, nextPayments, nextOneOffs] = at('b2');
  /* RED WHEN: the seat is part of the key, so the same money is put in or paid twice after a change of role. */
  expect(await nextDeposits.get(VAULT)).toMatchObject({ coin });
  expect(await nextPayments.get(VAULT)).toMatchObject({ amount: '7' });
  expect(await nextOneOffs.get(VAULT)).toMatchObject({ id: 'prop_1' });
  /* RED WHEN: a second is kept beside the first, and both may leave. */
  expect(await nextDeposits.claim(VAULT, { coin, recordedAt: 2 })).toBeNull();
});
