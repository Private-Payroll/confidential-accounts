/** Payroll's kinds, as the wallet's store takes them. */
import { newSecret } from 'midnight-identity/keys/derivation';
import { WalletKinds } from 'midnight-identity/store';
import { testBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { expect, it } from 'vitest';

import { PAYROLL_CACHES, PAYROLL_KINDS } from './kinds-in-the-wallets-store.js';

/** Every kind a browser may hold a row of. A name is added here with its kind, and never taken out. */
const EVER_KEPT = [
  'marks',
  'names',
  'open-last',
  'passkey-use',
  'payroll/charge',
  'payroll/coins',
  'payroll/deposit',
  'payroll/headers',
  'payroll/one-off',
  'payroll/payment',
  'payroll/public-deposit',
  'payroll/vault-made',
  'payroll/vault-secret',
  'payroll/vault-secret-run',
  'picked-for',
  'pieces',
  'pieces-used',
  'profile',
  'sends',
  'signed-in-to',
  'terms',
  'told-no-way-back',
  'words'
];

it('declares every kind that a browser may hold a row of', () => {
  const declared = [...Object.values(WalletKinds), ...PAYROLL_KINDS].map((kind) => kind.name);
  /* RED WHEN: a kind is no longer declared, so a wallet with a row of it can never be forgotten. */
  expect(declared.sort()).toEqual(EVER_KEPT);
});

it('keeps nothing of payroll in the clear, where a row would name a company', () => {
  expect(PAYROLL_KINDS.filter((kind) => kind.kept === 'clear')).toEqual([]);
});

it('keeps, when a wallet is forgotten, only what its money still hangs on', async () => {
  const browser = testBrowser();
  const tab = browser.tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });
  const id = await tab.landWallet({ root: newSecret(), arrived: 'made', passkeys: [testPasskey('first')], seen: [] });
  const until = Date.now() + 1;
  const put = PAYROLL_KINDS.map((kind) => ({
    kind,
    value: { any: 1 },
    ...(kind.atForget === 'until-its-day' ? { until } : {})
  }));
  await tab.of(id).change(put, () => ({ put, answer: undefined }));
  await tab.forgetWallet(id);
  const left = await browser.raw('midnight-wallet', 'records', 'readonly', (s) => s.getAllKeys());
  /* RED WHEN: a forget drops a claim on a payment that can still land, or a secret nobody else has. */
  expect(left.map((key) => (Array.isArray(key) ? key[1] : key))).toEqual([
    'payroll/coins',
    'payroll/deposit',
    'payroll/one-off',
    'payroll/payment',
    'payroll/public-deposit',
    'payroll/vault-secret',
    'payroll/vault-secret-run'
  ]);
  browser.close();
});
