/** Payroll's kinds, as the wallet's store takes them. */
import { newSecret, wordsFromSecret } from 'midnight-identity/keys/derivation';
import { toBase64Url } from 'midnight-identity/passkey/bytes';
import { bundleOf, type Kind, type Ride, rowsIn, staysBehind, WalletKinds } from 'midnight-identity/store';
import { testBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import { expect, it } from 'vitest';

import {
  LINES_OF_WHAT_CAME,
  LINES_OF_WHAT_STAYS,
  PAYROLL_CACHES,
  PAYROLL_KINDS
} from './kinds-in-the-wallets-store.js';

/** Every kind a browser may hold a row of. A name is added here with its kind, and never taken out. */
const EVER_KEPT = [
  'conversions',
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
  'records-offered',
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

/** What a kind asks of a row before it leaves; any other row goes as it is, whatever is in it. */
const SHAPED: Readonly<Record<string, object>> = {
  names: { wallet: 'row of names', accounts: {}, lastUsed: 3 },
  sends: { key: 'row of sends', outcome: null, understood: false },
  conversions: {
    payment: 'row of conversions',
    account: 0,
    request: { networkId: 'n', converter: 'c', kind: 'wrap', token: 't', amount: '6', to: 'us', nonce: 'x' },
    txIds: ['aa'],
    landsBy: 5,
    ended: null
  },
  pieces: {
    threshold: 2,
    rebuiltAt: 1,
    pieces: ['row of pieces', 'safe'].map((holder) => ({ holder, label: holder, lastVerified: null }))
  },
  profile: { schema: 'midnight-identity/profile/v1', held: [], grants: [], updatedAt: 1, is: 'row of profile' }
};

it('leaves with the wallet only as each kind says, and never with anything that opens it or a claim on moving money', async () => {
  const browser = testBrowser();
  const tab = browser.tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });
  const root = newSecret();
  const all: readonly Kind[] = [...Object.values(WalletKinds), ...PAYROLL_KINDS];
  const until = Date.now() + 3 * 86_400_000;
  const records = all.map((kind) => ({
    kind,
    sub: ['a'],
    value: SHAPED[kind.name] ?? { is: `row of ${kind.name}` },
    ...(kind.atForget === 'until-its-day' ? { until } : {})
  }));
  const passkey = { ...testPasskey('its-credential'), publicKeySpki: new Uint8Array(32).fill(7) };
  const id = await tab.landWallet({ root, arrived: 'made', passkeys: [passkey], records, seen: [] });
  const goes = async (ride: Ride): Promise<string[]> => {
    const { rows, leftOut } = await rowsIn((await bundleOf(tab, id, ride)).bytes, ride, all);
    const text = JSON.stringify(rows.map((row) => row.value));
    /* RED WHEN: the root, a passkey or a vault's secret is in what leaves, by either way. */
    for (const never of [
      toBase64Url(root),
      wordsFromSecret(root).join(' '),
      toBase64Url(passkey.publicKeySpki),
      'secret'
    ])
      expect(text.includes(never)).toBe(false);
    expect(leftOut).toBe(0);
    for (const { kind } of rows) expect(text).toContain(`row of ${kind.name}`);
    expect(text).not.toContain('lastUsed');
    return rows.map(({ kind }) => kind.name).sort();
  };
  /* RED WHEN: a kind begins or stops to leave and nobody chose it: a mark in a file, or a payment that may be made twice. */
  expect(await goes('pairing')).toEqual([
    'conversions',
    'marks',
    'names',
    'pieces',
    'pieces-used',
    'profile',
    'sends',
    'words'
  ]);
  expect(await goes('file')).toEqual(['conversions', 'names', 'payroll/coins', 'payroll/headers', 'pieces', 'profile']);
  const behind = await staysBehind(tab, id);
  /* RED WHEN: a device is cleared with the only claim on a deposit on it, and its person was not told. */
  expect(behind.map(({ kind, inAFile }) => [kind, inAFile])).toEqual([
    ['payroll/deposit', false],
    ['payroll/public-deposit', false],
    ['payroll/payment', false],
    ['payroll/charge', false],
    ['payroll/coins', true],
    ['payroll/one-off', false],
    ['payroll/vault-made', false],
    ['payroll/vault-secret', false],
    ['payroll/headers', true]
  ]);
  browser.close();
});

it('has a line for each kind that stays behind or comes from a file, so that a person is told of every one', () => {
  const told = (lines: ReadonlyMap<string, readonly string[]>): string[] => [...lines.values()].flat().sort();
  const named = (is: (kind: Kind) => boolean): string[] =>
    PAYROLL_KINDS.filter(is)
      .map(({ name }) => name)
      .sort();
  /* RED WHEN: a kind is told of on the line of another key, or on none. */
  expect(told(LINES_OF_WHAT_STAYS)).toEqual(
    named(({ leaves }) => leaves.by === 'file' || (leaves.by === 'never' && leaves.isMissed))
  );
  expect(told(LINES_OF_WHAT_CAME)).toEqual(named(({ leaves }) => leaves.by === 'file' || leaves.by === 'both'));
});
