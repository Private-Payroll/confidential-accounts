/** Money on its way from this browser, kept in the wallet's store until it lands: sealed under the person's own key, one
 * tab never writes over another's, and a record that cannot be read is never read as none. */
import { StorageError } from 'midnight-identity/store';
import { type TestBrowser, testBrowser } from 'midnight-identity/store/browser-store.test-support';
import { type Hex, newWrappingKeypair } from 'vaults-core/core/crypto.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type InFlightOpener, RecordNotReadHere } from './in-flight-on-this-device.js';
import { oneOffsRaised } from './one-off-under-way.js';
import { type DepositInFlight, depositLandsBy, depositsInFlight } from './private-deposit-in-flight.js';
import { chargesInFlight } from './run-charged-here.js';
import { recordsHere } from './testing/records-here.js';
import { coinsKeptOnThisDevice } from './vault-coins-kept-here.js';
import { vaultsMadeHere } from './vault-made-here.js';
import { type PaymentInFlight, paymentLandsBy, paymentsInFlight } from './vault-payment-in-flight.js';

const VAULT = 'AB'.repeat(32);
const OTHER_VAULT = 'cd'.repeat(32);
const NONCE = '4f1a9c'.repeat(10) + '4f1a';
const TOKEN = '9d3e71'.repeat(10) + '9d3e';
const DAY = 86_400_000;
const NOW = Date.UTC(2030, 0, 5, 12);
const deposit: DepositInFlight = {
  coin: { nonce: NONCE, token: TOKEN, value: '735192448' },
  recordedAt: NOW,
  timeToLive: NOW + 3_600_000,
  transaction: 'p-1-reference-q7'
};
const payment: PaymentInFlight = {
  spent: { nonce: '2b7c5e'.repeat(10) + '2b7c', token: TOKEN, value: '918273645' },
  amount: '546372819',
  change: { nonce: '6d18a4'.repeat(10) + '6d18', token: TOKEN, value: '371900826' },
  recordedAt: NOW,
  identifiers: ['o-4-reference-q7']
};
const aPerson = (): InFlightOpener => ({ wrappingSecret: newWrappingKeypair().secret });

let browser: TestBrowser;
let ada: InFlightOpener;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  browser = testBrowser();
  ada = aPerson();
});
afterEach(() => {
  browser.close();
  vi.useRealTimers();
});

const RECORDS = ['midnight-wallet', 'records'] as const;
interface RawRow {
  readonly value: { readonly claim: string; readonly sealed: { readonly iv: Uint8Array; readonly body: Uint8Array } };
  readonly until?: number;
}
const rowsKept = () => browser.raw<RawRow[]>(...RECORDS, 'readonly', (s) => s.getAll());
const namesKept = () => browser.raw(...RECORDS, 'readonly', (s) => s.getAllKeys());
/** Puts another value in the one row there is, as damage would leave it. */
const damaged = async (value: unknown): Promise<void> => {
  const [name] = await namesKept();
  const [row] = await rowsKept();
  await browser.raw(...RECORDS, 'readwrite', (s) => s.put({ ...row, value }, name));
};
const NOT_OPENING = { claim: 'aa'.repeat(16), sealed: { iv: new Uint8Array(12), body: new Uint8Array(40) } };

describe('a deposit or a payment on its way, in this browser', () => {
  it('is read back as it was kept, under any spelling of the vault, after a reload, until it is forgotten', async () => {
    const kept = depositsInFlight(recordsHere(browser), ada);
    expect(await kept.get(VAULT)).toBeNull();
    const claim = await kept.claim(VAULT, deposit);
    const reloaded = depositsInFlight(recordsHere(browser), { ...ada });
    expect(await reloaded.get('ab'.repeat(32))).toEqual({ ...deposit, claim });
    await kept.update(VAULT, claim!, { ...deposit, transaction: 'p-2' });
    expect(await reloaded.get(VAULT)).toEqual({ ...deposit, transaction: 'p-2', claim });
    await reloaded.forget(VAULT, claim!);
    expect(await kept.get(VAULT)).toBeNull();
  });

  it("two tabs cannot overwrite or forget each other's record", async () => {
    const [tabA, tabB] = [depositsInFlight(recordsHere(browser), ada), depositsInFlight(recordsHere(browser), ada)];
    const claims = await Promise.all([
      tabA.claim(VAULT, deposit),
      tabB.claim(VAULT, { ...deposit, transaction: 'the other tab' })
    ]);
    /* RED WHEN: keeping a record is a plain put, so the second tab writes over the first. */
    expect(claims.filter((c) => c !== null)).toHaveLength(1);
    const standing = await tabA.get(VAULT);
    const lost = 'f0'.repeat(16);
    await tabB.update(VAULT, lost, { ...deposit, transaction: 'not mine' });
    await tabB.forget(VAULT, lost);
    /* RED WHEN: an update or a forget ignores the claim. */
    expect(await tabA.get(VAULT)).toEqual(standing);
    /* RED WHEN: a payment and a deposit share one place, and one refuses the other. */
    expect(await paymentsInFlight(recordsHere(browser), ada).claim(VAULT, payment)).not.toBeNull();
  });

  it('two tabs paying one leg: one is kept and may leave, the other is stopped', async () => {
    const inTab = () => paymentsInFlight(recordsHere(browser), ada).claim(VAULT, payment);
    /* RED WHEN: whether one is kept is looked at before the transaction that keeps it. */
    expect((await Promise.all([inTab(), inTab()])).filter((c) => c !== null)).toHaveLength(1);
  });

  it('a kept payment taken up again in two tabs is taken by one, with the very same finished bytes', async () => {
    const [tabA, tabB] = [paymentsInFlight(recordsHere(browser), ada), paymentsInFlight(recordsHere(browser), ada)];
    const first = (await tabA.claim(VAULT, { ...payment, transaction: 'THE BYTES' }))!;
    const again = async (tab: typeof tabA) => {
      const { claim, ...record } = (await tab.get(VAULT))!;
      return tab.reclaim(VAULT, claim, record);
    };
    /* RED WHEN: both tabs take one record up, and each believes the payment is its own to send. */
    expect((await Promise.all([again(tabA), again(tabB)])).filter((c) => c !== null)).toHaveLength(1);
    await tabA.forget(VAULT, first);
    /* RED WHEN: the press that kept a record first can still let it go once another has taken it up. */
    expect(await tabB.get(VAULT)).toMatchObject({ transaction: 'THE BYTES' });
  });

  it('keeps nothing in the clear but the kind, a random claim and the day it ends', async () => {
    await depositsInFlight(recordsHere(browser), ada).claim(VAULT, deposit);
    await paymentsInFlight(recordsHere(browser), ada).claim(OTHER_VAULT, payment);
    const bytesAsText = (_: string, x: unknown) =>
      ArrayBuffer.isView(x) ? Buffer.from(x.buffer, x.byteOffset, x.byteLength).toString('latin1') : x;
    const raw = JSON.stringify([await namesKept(), await rowsKept()], bytesAsText).toLowerCase();
    const plain = JSON.stringify([VAULT, OTHER_VAULT, deposit, payment]).toLowerCase();
    const secrets = [
      VAULT,
      OTHER_VAULT,
      NONCE,
      TOKEN,
      deposit.coin.value,
      'p-1-reference',
      'o-4-reference',
      '918273645'
    ];
    for (const secret of [...secrets, payment.amount, payment.spent.nonce, payment.change!.nonce]) {
      expect(plain).toContain(secret.toLowerCase());
      /* RED WHEN: a record is kept without its seal, or under the vault it is of. */
      expect(raw).not.toContain(secret.toLowerCase());
    }
    for (const row of await rowsKept()) {
      expect(Object.keys(row).sort()).toEqual(['until', 'v', 'value']);
      expect(Object.keys(row.value).sort()).toEqual(['claim', 'sealed']);
    }
  });

  it('is another person’s to neither read nor see, and a record moved to another vault, kind or claim does not open', async () => {
    const kept = depositsInFlight(recordsHere(browser), ada);
    await kept.claim(VAULT, deposit);
    expect(await depositsInFlight(recordsHere(browser), aPerson()).get(VAULT)).toBeNull();
    const [moved] = await rowsKept();
    await kept.claim(OTHER_VAULT, deposit);
    const other = (await namesKept()).find((_, i, all) => all.length === 2 && i === 1);
    const [first] = await namesKept();
    /* Both rows now hold the first vault's record, so exactly one of the two vaults still reads. */
    await browser.raw(...RECORDS, 'readwrite', (s) => s.put(moved, first));
    await browser.raw(...RECORDS, 'readwrite', (s) => s.put(moved, other));
    const read = await Promise.allSettled([kept.get(VAULT), kept.get(OTHER_VAULT)]);
    /* RED WHEN: the vault is not bound into the seal. */
    expect(read.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(depositsInFlight(recordsHere(browser), { wrappingSecret: '' as Hex }).get(VAULT)).rejects.toThrow(
      /keys for this company are not open/u
    );
  });
});

describe('a record that cannot be read', () => {
  it('is never none: nothing is kept over it until what it records can no longer happen, and then it gives way', async () => {
    const kept = depositsInFlight(recordsHere(browser), ada);
    await kept.claim(VAULT, deposit);
    for (const value of [NOT_OPENING, 'not a record']) {
      await damaged(value);
      /* RED WHEN: a deposit that may still arrive is read as none, and the same money is put in twice. */
      await expect(kept.get(VAULT)).rejects.toBeInstanceOf(RecordNotReadHere);
      await expect(kept.claim(VAULT, deposit)).rejects.toMatchObject({ kind: 'deposit', nothingWasSent: true });
    }
    vi.setSystemTime(depositLandsBy(deposit) + 2 * DAY + 1);
    /* RED WHEN: a record nobody can read stops every deposit into this vault for ever. */
    expect(await kept.get(VAULT)).toBeNull();
    expect(await kept.claim(VAULT, deposit)).not.toBeNull();
  });

  it('of a charge, or of a vault made, is said and gives way to a new one: losing either costs nothing', async () => {
    const charges = chargesInFlight(recordsHere(browser), ada);
    await charges.claim(VAULT, { proposal: 'one' });
    await damaged(NOT_OPENING);
    await expect(charges.get(VAULT)).rejects.toBeInstanceOf(RecordNotReadHere);
    /* RED WHEN: with no day to end on, it stops every run of this vault for ever. */
    expect(await charges.claim(VAULT, { proposal: 'two' })).not.toBeNull();
    expect(await charges.get(VAULT)).toMatchObject({ proposal: 'two' });
  });

  it('of a later version is left as it is', async () => {
    const kept = chargesInFlight(recordsHere(browser), ada);
    await kept.claim(VAULT, { proposal: 'one' });
    const [name] = await namesKept();
    await browser.raw(...RECORDS, 'readwrite', (s) => s.put({ v: 99, value: 'later' }, name));
    await expect(kept.get(VAULT)).rejects.toBeInstanceOf(StorageError);
    await expect(kept.claim(VAULT, { proposal: 'two' })).rejects.toThrow(/Reload the page/u);
    expect(await rowsKept()).toEqual([{ v: 99, value: 'later' }]);
  });
});

describe('the day a record ends', () => {
  it('is a day past the last time it can land, or for a one-off be paid, and is rewritten with every change', async () => {
    const wholeDayAfter = (ms: number) => Math.ceil((ms + DAY) / DAY) * DAY;
    const untilNow = async () => (await rowsKept())[0]?.until;
    const records = recordsHere(browser);
    const deposits = depositsInFlight(records, ada);
    const claim = (await deposits.claim(VAULT, deposit))!;
    expect(await untilNow()).toBe(wholeDayAfter(depositLandsBy(deposit)));
    const later = { ...deposit, timeToLive: NOW + 9 * DAY };
    await deposits.update(VAULT, claim, later);
    expect(await untilNow()).toBe(wholeDayAfter(depositLandsBy(later)));
    await deposits.forget(VAULT, claim);
    const payments = paymentsInFlight(records, ada);
    const paid = (await payments.claim(VAULT, payment))!;
    expect(await untilNow()).toBe(wholeDayAfter(paymentLandsBy(payment)));
    await payments.forget(VAULT, paid);
    const closesAt = String(Math.floor(NOW / 1000) + 30 * 86_400);
    await oneOffsRaised(records, ada).claim(VAULT, { id: 'p', chainId: 'c', createdAt: '', closesAt });
    expect(await untilNow()).toBe(wholeDayAfter(Number(closesAt) * 1000));
  });

  it('is not said of a charge, a vault made or a coin', async () => {
    const records = recordsHere(browser);
    await chargesInFlight(records, ada).claim(VAULT, { proposal: 'one' });
    await vaultsMadeHere(records, ada).claim(VAULT, {
      vault: VAULT,
      transaction: 'T',
      landsBy: NOW,
      holders: { committee: [], threshold: 1 }
    });
    await coinsKeptOnThisDevice(records, ada).keep(VAULT, [deposit.coin]);
    expect((await rowsKept()).map((row) => row.until)).toEqual([undefined, undefined, undefined]);
  });
});

describe('coins kept from a vault', () => {
  const coin = (n: number) => ({ nonce: n.toString(16).padStart(64, '0'), token: TOKEN, value: '7' });

  it('are a row each: two tabs that each keep one both stay, and the same one is kept once', async () => {
    const [tabA, tabB] = [
      coinsKeptOnThisDevice(recordsHere(browser), ada),
      coinsKeptOnThisDevice(recordsHere(browser), ada)
    ];
    await Promise.all([tabA.keep(VAULT, [coin(1), coin(2)]), tabB.keep(VAULT, [coin(2), coin(3)])]);
    const { coins, unread } = await tabA.coins('ab'.repeat(32));
    /* RED WHEN: a vault's coins are one record, and the tab that writes last drops the other's. */
    expect(coins.map((c) => c.nonce).sort()).toEqual([coin(1).nonce, coin(2).nonce, coin(3).nonce]);
    expect(unread).toBe(0);
    expect((await tabA.coins(OTHER_VAULT)).coins).toEqual([]);
  });

  it('that do not open are counted, and one kept again takes its own place', async () => {
    const kept = coinsKeptOnThisDevice(recordsHere(browser), ada);
    await kept.keep(VAULT, [coin(1)]);
    await damaged(NOT_OPENING);
    /* RED WHEN: a coin that cannot be read is passed over as though none were kept. */
    expect(await kept.coins(VAULT)).toEqual({ coins: [], unread: 1 });
    await kept.keep(VAULT, [coin(1)]);
    expect(await kept.coins(VAULT)).toEqual({ coins: [coin(1)], unread: 0 });
  });
});

it('a browser that is out of space, or one holding a stopped tab, says so in words for the person', async () => {
  const kept = depositsInFlight(recordsHere(browser), ada);
  await kept.get(VAULT);
  browser.fill('for-good');
  await expect(kept.claim(VAULT, deposit)).rejects.toThrow(/no money moved\. This browser is out of space/u);
});
