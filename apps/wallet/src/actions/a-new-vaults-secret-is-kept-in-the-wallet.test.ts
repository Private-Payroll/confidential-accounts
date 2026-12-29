// @vitest-environment jsdom
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import type { Hex } from 'vaults-core/core/crypto.js';
import type { SealedPool } from 'vaults-core/midnight/vault-pool.js';
import { PAYROLL_KINDS, PayrollKinds } from 'vaults-web-shared/kinds-in-the-wallets-store.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import type { RunKept, SecretKeptHere } from 'vaults-web-shared/vault-doors.js';
import { standIn } from 'vaults-web-shared/vault-operation.test-support.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openWalletId } from '../accounts/wallets-held.js';
import { aFreshBrowser, aWalletHere, loadedAgain } from '../testing/wallets-here.js';
import {
  aCompanyOfOneSeat,
  aDirectoryWith,
  aOneOffPaymentReach,
  aStepContext,
  intent,
  judgesServing
} from './a-company-reach.test-support.js';
import { payDoorsFor } from './one-off-payment-doors.js';
import { vaultDoorsFor } from './vault-doors-here.js';
import { vaultSecretsKeptFor } from './vault-secret-kept.js';

/* A new vault's secret is kept in the wallet's own store, for one person and one vault, until it is dropped; one the store
 * will not keep refuses, so the filing that would follow never leaves. */

const V = 'ab'.repeat(32) as Hex;
const FIRST = '51'.repeat(32) as Hex;
const SECOND = '52'.repeat(32) as Hex;
const SET = 'c3'.repeat(32) as Hex;
const NONE = { records: [], unread: 0 };
const filed = (of: string): SealedPool => standIn<SealedPool>({ version: 1, vault: `sealed-${of}` });
const run = (part: string): RunKept => ({
  vault: V,
  commitment: SET,
  previous: '00'.repeat(32) as Hex,
  copies: [{ reader: 'e1'.repeat(32) as Hex, parts: [part.repeat(32) as Hex], path: [] }]
});

let browser: TestBrowser;
let wallet: string;
beforeEach(async () => {
  browser = await aFreshBrowser();
  wallet = await aWalletHere();
  await walletStore().openRoot(wallet);
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** The rows of the store's records as they lie on the disk, with their keys, as text. */
const onDisk = async (): Promise<string> => {
  const of = <T>(ask: (s: IDBObjectStore) => IDBRequest<T>) =>
    browser.raw('midnight-wallet', 'records', 'readonly', ask);
  const rows = await of((s) => s.getAll());
  return JSON.stringify(rows, (_k, v: unknown) =>
    ArrayBuffer.isView(v) ? Buffer.from(v.buffer).toString('latin1') : v
  );
};
const keptFor = (person: string): SecretKeptHere => vaultSecretsKeptFor(walletStore().of(wallet), person);
const hers = (): SecretKeptHere => keptFor('usr_ada');

describe("a new vault's secret kept in the wallet", () => {
  it('is held for the person and the vault it was kept for, and dropped when asked', async () => {
    await hers().keep(V, FIRST, filed('cd'));
    // RED WHEN: the kept record lies in the store as plain text, not sealed under the wallet's own key
    expect(await onDisk()).not.toContain('sealed-cd');
    // RED WHEN: a kept secret is not given back after a reload, or is given back to another person or for another vault
    await loadedAgain(browser);
    await walletStore().openRoot(wallet);
    expect(await hers().held(V)).toEqual({ records: [filed('cd')], unread: 0 });
    expect(await keptFor('usr_bo').held(V)).toEqual(NONE);
    expect(await hers().held('ef'.repeat(32) as Hex)).toEqual(NONE);
    await hers().drop(V, FIRST, SET);
    // RED WHEN: a secret is kept on after the vault has started
    expect(await hers().held(V)).toEqual(NONE);
  });

  it('refuses when the store did not keep it', async () => {
    browser.fill('for-good');
    // RED WHEN: a secret the store refused is reported kept, so its filing leaves with no copy in the wallet
    await expect(hers().keep(V, FIRST, filed('cd'))).rejects.toThrow(/could not keep/);
    await expect(hers().keepRun!(V, run('f1'))).rejects.toThrow(/could not keep the run/);
    browser.fill('freed');
    expect([await hers().held(V), await hers().runsHeld!(V, SET)]).toEqual([NONE, []]);
  });

  it('gives the other secrets back and counts one that cannot be read, and answers no runs where one cannot', async () => {
    await hers().keep(V, FIRST, filed('cd'));
    await hers().keep(V, SECOND, filed('ef'));
    await hers().keepRun!(V, run('f1'));
    const { vaultSecret, vaultSecretRun } = PayrollKinds;
    const damageOneOf = async (kind: string) => {
      const keys = await browser.raw('midnight-wallet', 'records', 'readonly', (s) => s.getAllKeys());
      const key = keys.find((k) => Array.isArray(k) && k.includes(kind));
      if (key === undefined) throw new Error(`no row of ${kind}`);
      await browser.raw('midnight-wallet', 'records', 'readwrite', (s) => s.put({ torn: true }, key));
    };
    await damageOneOf(vaultSecret.name);
    // RED WHEN: one damaged row takes every other secret of the vault with it, or is passed over without a word
    const held = await hers().held(V);
    expect([held.records.length, held.unread]).toEqual([1, 1]);
    await damageOneOf(vaultSecretRun.name);
    // RED WHEN: a run that cannot be read is passed over, though it may have given the secret to a signer who left
    expect(await hers().runsHeld!(V, SET)).toBeNull();
  });

  it("keeps a run's copies for the person, the vault and the commitment it sets, sealed, oldest first", async () => {
    vi.spyOn(Date, 'now').mockReturnValueOnce(1).mockReturnValueOnce(2).mockReturnValueOnce(3);
    await hers().keepRun!(V, run('f1'));
    // RED WHEN: the copies lie in the store as plain text
    expect(await onDisk()).not.toContain('f1f1');
    // RED WHEN: a later run of the same secret overwrites the earlier one, so who the earlier one sealed it to is lost
    await hers().keepRun!(V, run('f2'));
    expect(await hers().runsHeld!(V, SET)).toEqual([run('f1'), run('f2')]);
    // RED WHEN: a run is given back for another person, vault or commitment
    expect(await hers().runsHeld!(V, 'c4'.repeat(32) as Hex)).toEqual([]);
    expect(await keptFor('usr_bo').runsHeld!(V, SET)).toEqual([]);
    await hers().drop(V, FIRST, SET);
    expect(await hers().runsHeld!(V, SET)).toEqual([]);
  });

  it('TWO TABS CHANGING ONE VAULT’S SECRET BOTH KEEP THEIRS, AND THE ONE FILED FIRST LEAVES THE OTHER’S', async () => {
    const mine = hers();
    const otherTab = browser.tab({ kinds: PAYROLL_KINDS });
    await otherTab.openRoot(wallet);
    const other = vaultSecretsKeptFor(otherTab.of(wallet), 'usr_ada');
    await Promise.all([mine.keep(V, FIRST, filed('cd')), other.keep(V, SECOND, filed('ef'))]);
    // RED WHEN: the tab that keeps second writes over the first's, so a secret the chain comes to hold is nowhere
    for (const tab of [mine, other]) expect((await tab.held(V)).records).toHaveLength(2);
    await mine.drop(V, FIRST, SET);
    // RED WHEN: the tab whose secret is filed takes the other tab's away with its own
    expect(await other.held(V)).toEqual({ records: [filed('ef')], unread: 0 });
  });

  it("RED WHEN: an act keeps a vault's secret under the wallet this window looks at, not under the one that acts", async () => {
    const looked = await aWalletHere();
    await walletStore().openRoot(looked);
    expect(openWalletId()).toBe(looked);
    const acting = walletStore().of(wallet);
    const r = aCompanyOfOneSeat({
      onDevice: acting,
      judges: judgesServing({
        directoryHereFor: () => async () => aDirectoryWith('acc_1', []),
        filingJudgeFor: () => async () => () => null
      })
    });
    const ctx = aStepContext({
      intent: intent('create-vault', {}),
      steps: 4,
      keys: { accounts: {} },
      tell: () => undefined
    });
    const pause = async () => undefined;
    const doors = [vaultDoorsFor(ctx, r, { pause, indexerHttp: '' }), payDoorsFor(ctx, r, aOneOffPaymentReach())];
    for (const [i, { secretKeptHere }] of doors.entries())
      await secretKeptHere!.keep(V, [FIRST, SECOND][i]!, filed(`c${i}`));
    expect((await vaultSecretsKeptFor(acting, 'usr_a').held(V)).records).toHaveLength(2);
    expect(await vaultSecretsKeptFor(walletStore().of(looked), 'usr_a').held(V)).toEqual(NONE);
  });

  it('A CHANGED SECRET NOT YET FILED SURVIVES A FORGET, AND IS THERE WHEN THE WALLET COMES BACK', async () => {
    const root = await walletStore().openRoot(wallet);
    await hers().keep(V, FIRST, filed('cd'));
    await hers().keepRun!(V, run('f1'));
    await walletStore().forgetWallet(wallet);
    expect(walletStore().wallets()).toEqual([]);
    await walletStore().openRoot(await aWalletHere({ secret: root }));
    // RED WHEN: a forget takes away the only copy of a secret the chain may already hold
    expect(await hers().held(V)).toEqual({ records: [filed('cd')], unread: 0 });
    expect(await hers().runsHeld!(V, SET)).toEqual([run('f1')]);
  });
});
