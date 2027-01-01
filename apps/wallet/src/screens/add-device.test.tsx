// @vitest-environment jsdom
/** Adding a device: two screens stand for two devices and exchange what they show, through the real pairing library. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import type * as Identity from 'midnight-identity';
import type { Secret } from 'midnight-identity';
import { sealKeys } from 'midnight-identity';
import { askToPair, LAST_STEP_MS, PAIRING_TTL_MS } from 'midnight-identity/devices/pairing';
import { newSecret } from 'midnight-identity/keys/derivation';
import { sameBytes, toBase64Url } from 'midnight-identity/passkey/bytes';
import { type RowToKeep, walletIdOf, WalletKinds, type WalletStore } from 'midnight-identity/store';
import { testBrowser, testPasskey } from 'midnight-identity/store/browser-store.test-support';
import {
  PAYROLL_CACHES,
  PAYROLL_KINDS,
  PayrollKinds,
  VaultMoneyKinds
} from 'vaults-web-shared/kinds-in-the-wallets-store.js';
import type * as TheStore from 'vaults-web-shared/the-wallets-store.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canComeBack } from '../accounts/can-come-back.js';
import { namesOf, walletNameOf } from '../accounts/wallet-names.js';
import { heldWallets } from '../accounts/wallets-held.js';
import { App } from '../app.js';
import { sendRecordsFor } from '../chain/pending.js';
import { recordOf } from '../chain/send-record.js';
import { beingMade } from '../chain/sends-being-made.js';
import { WHY_REFUSED } from '../lib/refusals.js';
import en from '../locales/en.json';
import type { Session } from '../session.js';
import { SessionProvider } from '../session.js';
import { aPasskeyThatAnswers, type PasskeyThatAnswers, promptClosed } from '../testing/a-passkey-that-answers.js';
import { asksWith, InASession, usedPasskey } from '../testing/in-a-session.js';
import { anOpenSession, aSession, reachesPhase, until } from '../testing/open-session.js';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../testing/render.js';
import { aFreshBrowser, aWalletHere, rowKept, secretOf } from '../testing/wallets-here.js';
import { waysBackOf } from '../testing/ways-back-of.js';
import { OfferDevice } from './add-device.js';
import { ReceiveDevice } from './receive-device.js';

const { theirs } = vi.hoisted(() => ({
  /** The old device's store, while it is the one that acts. */
  theirs: { store: null as WalletStore | null }
}));
/* Watched, since what matters is when the wallet is sealed: sealed early and shown late looks the same. */
vi.mock('midnight-identity', async (importOriginal) => {
  const library = await importOriginal<typeof Identity>();
  return { ...library, sealKeys: vi.fn(library.sealKeys) };
});
/* One page has one store: here two devices share the page. */
vi.mock('vaults-web-shared/the-wallets-store.js', async (importOriginal) => {
  const page = await importOriginal<typeof TheStore>();
  return { ...page, walletStore: () => theirs.store ?? page.walletStore() };
});
/* No chain is read here. */
vi.mock('./companies-found-again.js', () => ({
  CompaniesFoundAgain: () => null,
  liveFind: () => new Promise<never>(() => undefined)
}));
/** Only ever counted: a failure that prints its calls prints a wallet's secret. */
const seals = vi.mocked(sealKeys);

/* jsdom is its own realm, where Node's `Buffer` fails the crypto libraries' `instanceof Uint8Array`. */
Reflect.set(globalThis, 'Buffer', PolyfillBuffer);

let browser: Awaited<ReturnType<typeof aFreshBrowser>>;
let authenticator: PasskeyThatAnswers;
beforeEach(async () => {
  browser = await aFreshBrowser();
  vi.stubGlobal('PublicKeyCredential', class {});
  authenticator = await aPasskeyThatAnswers();
  seals.mockClear();
  theirs.store = null;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.location.hash = '';
  vi.unstubAllGlobals();
});

/** The old device's own browser, with nothing kept but its wallet, for a test that says nothing of records. */
let store: WalletStore | null = null;
type Device = ReturnType<typeof within>;
const SEND = 'Yes, send it with my passkey';
const MAKE = 'Make a passkey';

function theOldDevice(secret: Uint8Array, askAgain: Session['askAgain'] = () => Promise.resolve(usedPasskey())) {
  const drawn = render(
    <InASession askAgain={askAgain}>
      <OfferDevice secret={secret} />
    </InASession>
  );
  return within(drawn.container);
}
/** Both devices; the browser's store is the new one's, but while the old one sends. */
function bothDevices(secret: Uint8Array, askAgain?: Session['askAgain']) {
  const old = theOldDevice(secret, askAgain);
  const now = aSession(<ReceiveDevice />);
  const last = document.body.lastElementChild;
  if (!(last instanceof HTMLElement)) throw new Error('the new device was not drawn');
  return { old, fresh: within(last), now };
}
/** Types a part into a device, as somebody with no camera does. */
function types(to: Device, label: string, payload: string): void {
  fireEvent.change(to.getByLabelText(label), { target: { value: payload } });
  fireEvent.click(to.getByText('Use it'));
}
/** Reads what one device shows and types it into the other. */
function carry(from: Device, shown: string, to: Device, label: string): string {
  const payload = from.getByTestId(shown).textContent ?? '';
  expect(payload).not.toBe('');
  types(to, label, payload);
  return payload;
}
const KEY = 'The codes the new device shows, as text';
const LAST = 'The wallet’s codes, as text';
/** Brings the old device to its number, and the new one to where that is typed. */
function toTheNumber(old: Device, fresh: Device) {
  fireEvent.click(fresh.getByText('Show my codes'));
  const crossed = [
    carry(fresh, 'receive-code', old, KEY),
    carry(old, 'offer-commitment', fresh, 'The other device’s first code, as text'),
    carry(fresh, 'receive-nonce', old, 'The new device’s answer, as text'),
    carry(old, 'offer-reveal', fresh, 'The other device’s codes, as text')
  ];
  return { shown: old.getByTestId('offer-digits').textContent ?? '', crossed };
}
function typesTheNumber(fresh: Device, digits: string): void {
  /* The new device does not show its own number until the other's has been typed. */
  expect(fresh.queryByTestId('receive-digits')).toBeNull();
  fireEvent.change(fresh.getByLabelText('The number on the other device'), { target: { value: digits } });
  fireEvent.click(fresh.getByText('Compare the numbers'));
}
function toTheNumbers(old: Device, fresh: Device) {
  const { shown, crossed } = toTheNumber(old, fresh);
  typesTheNumber(fresh, shown);
  return { shown, crossed };
}
/** Makes the old device send: its own browser is the one read meanwhile, where it has one. */
async function sends(old: Device, from: WalletStore | null = null): Promise<string> {
  theirs.store = from;
  try {
    fireEvent.click(old.getByText(SEND));
    return (await old.findByTestId('offer-sealed')).textContent ?? '';
  } finally {
    theirs.store = null;
  }
}
/** Sends the sealed wallet over, and waits until the new device has opened it. */
async function sendsItOver(old: Device, fresh: Device, from: WalletStore | null = store): Promise<void> {
  types(fresh, LAST, await sends(old, from));
  expect(await fresh.findByText('The wallet has come over.')).toBeTruthy();
}
/** One conversion of one token, each time another payment of it. */
const aConversion = (txId: string, ended: string | null = null, landsBy = Date.now() + 60_000) => ({
  payment: txId,
  account: 0,
  request: { networkId: 'preprod', converter: 'c', kind: 'wrap', token: 't', amount: '60', to: 'us', nonce: txId },
  txIds: [txId],
  landsBy,
  ended
});
const rowOfConversion = (value: ReturnType<typeof aConversion>) => ({
  kind: WalletKinds.conversions,
  sub: ['preprod', 'wrap', 't'],
  value
});
/** A payment whose end is not known. */
const aSend = (key: string, ttlAt = Date.now() + 60_000) =>
  recordOf(
    {
      identifiers: [key],
      kind: 'shielded',
      parts: [0],
      recipientBech32: `mn_addr_preprod1${key}`,
      stars: 5n,
      feeSpecks: 1n,
      ttlAt,
      feeSpent: [],
      fromBlock: '5'
    },
    0
  );
/** A browser of the old device's own, with this wallet open in one tab of it. */
async function theirBrowserAndTabs(secret: Secret, records: readonly RowToKeep[] = []) {
  const { tab } = testBrowser();
  const its = tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });
  await its.landWallet({ root: secret, arrived: 'made', passkeys: [testPasskey('theirs')], records, seen: [] });
  return { tab, its };
}
const theirBrowser = async (secret: Secret, records: readonly RowToKeep[] = []): Promise<WalletStore> =>
  (await theirBrowserAndTabs(secret, records)).its;
const passkeysOf = (id: string) =>
  walletStore()
    .passkeysOf(id)
    .map(({ credentialId }) => credentialId);

/** Both devices, the old one with a browser of its own. */
async function both(records: readonly RowToKeep[] = [], askAgain?: Session['askAgain']) {
  const secret = newSecret();
  store = await theirBrowser(secret, records);
  return { secret, id: walletIdOf(secret), ...bothDevices(secret, askAgain) };
}
const page = (device: Device): string => device.getByRole('heading', { level: 1 }).parentElement?.textContent ?? '';

describe('the numbers', () => {
  it('are the same on both screens, and are in nothing that crosses', async () => {
    const { old, fresh } = await both();
    const { shown, crossed } = toTheNumbers(old, fresh);
    expect(shown).toMatch(/^\d{2}$/);
    expect(fresh.getByText(`Both devices have the number ${shown}.`)).toBeTruthy();
    expect(crossed.every((payload) => payload.length > 20)).toBe(true);
    expect(seals.mock.calls.length).toBe(0);
    expect(old.queryByTestId('offer-sealed')).toBeNull();
  });

  it('that differ are typed once more with nothing to copy them from, and a second time stop the new device', async () => {
    const { old, fresh, now } = await both();
    const { shown } = toTheNumber(old, fresh);
    const other = String((Number(shown) + 1) % 100).padStart(2, '0');
    typesTheNumber(fresh, other);
    expect(fresh.getByText('The numbers are not the same.')).toBeTruthy();
    expect(page(fresh)).toContain('Do not press Yes on the other device.');
    /* RED WHEN: a person copies this device's number into the field, and somebody in between is given the wallet. */
    expect(page(fresh)).not.toContain(shown);
    expect(fresh.queryByLabelText(LAST)).toBeNull();
    typesTheNumber(fresh, other);
    expect(fresh.getByText('Stopped. Nothing was opened.')).toBeTruthy();
    expect(page(fresh)).toContain('If you already pressed Yes there, move your money to a new wallet now.');
    expect(page(fresh)).not.toContain(shown);
    expect(fresh.queryByLabelText('The number on the other device')).toBeNull();
    fireEvent.click(old.getByText('No, stop'));
    expect(old.getByText('Stopped. Nothing was sent.')).toBeTruthy();
    expect(seals.mock.calls.length).toBe(0);
    expect(now().arriving).toBeNull();
    fireEvent.click(old.getByText('Start again'));
    expect(old.getByText('Add another device.')).toBeTruthy();
  });

  it('mistyped once can be typed right', async () => {
    const { old, fresh } = await both();
    const { shown } = toTheNumber(old, fresh);
    typesTheNumber(fresh, String((Number(shown) + 1) % 100).padStart(2, '0'));
    typesTheNumber(fresh, shown);
    expect(fresh.getByText(`Both devices have the number ${shown}.`)).toBeTruthy();
  });
});

describe('what a device is shown', () => {
  it('is refused when it is another answer than the one committed to', async () => {
    const { old, fresh } = await both();
    fireEvent.click(fresh.getByText('Show my codes'));
    carry(fresh, 'receive-code', old, KEY);
    carry(old, 'offer-commitment', fresh, 'The other device’s first code, as text');
    types(fresh, 'The other device’s codes, as text', toBase64Url(crypto.getRandomValues(new Uint8Array(1120))));
    expect(fresh.getByText(/^What the other device showed does not match\. Stop on both devices/u)).toBeTruthy();
    expect(fresh.queryByLabelText('The number on the other device')).toBeNull();
  });

  it('is refused when its code is too old', async () => {
    const { old } = await both();
    types(old, KEY, askToPair(Date.now() - 10 * 60 * 1000).code);
    expect(old.getByText('This took too long, so it stopped.')).toBeTruthy();
  });

  it('is refused, and may be read again, when the sealed wallet was altered', async () => {
    const { old, fresh, now } = await both();
    toTheNumbers(old, fresh);
    const sealed = await sends(old, store);
    types(fresh, LAST, `${sealed.slice(0, 90)}${sealed[90] === 'A' ? 'B' : 'A'}${sealed.slice(91)}`);
    expect(await fresh.findByText('This could not be opened. Start again on both devices.')).toBeTruthy();
    expect([now().arriving, heldWallets()]).toEqual([null, []]);
    types(fresh, LAST, sealed);
    expect(await fresh.findByText('The wallet has come over.')).toBeTruthy();
  });
});

describe('sending the wallet', () => {
  it('waits for a passkey, sends nothing when it is not used, and may be tried again', async () => {
    const answer = vi.fn(() => Promise.resolve(true)).mockResolvedValueOnce(false);
    const { old, fresh } = await both([], asksWith(answer));
    toTheNumbers(old, fresh);
    fireEvent.click(old.getByText(SEND));
    /* RED WHEN: whoever sits down at an open wallet copies it to a phone of their own. */
    expect(await old.findByText('Your passkey was not used, so nothing was sent.')).toBeTruthy();
    expect(seals.mock.calls.length).toBe(0);
    expect(await sends(old, store)).not.toBe('');
    expect(answer).toHaveBeenCalledWith('add-device');
  });

  it('that is stopped while the passkey is asked for seals nothing when the passkey is used after all', async () => {
    let answers = (_yes: boolean): void => undefined;
    const asked = new Promise<boolean>((resolve) => {
      answers = resolve;
    });
    const { old, fresh } = await both(
      [],
      asksWith(() => asked)
    );
    toTheNumbers(old, fresh);
    theirs.store = store;
    fireEvent.click(old.getByText(SEND));
    fireEvent.click(old.getByText('No, stop'));
    await act(async () => {
      answers(true);
      await new Promise((settled) => setTimeout(settled, 50));
    });
    /* RED WHEN: a wallet is sealed for a device that its person has just said is not theirs. */
    expect(seals.mock.calls.length).toBe(0);
    expect(old.getByText('Stopped. Nothing was sent.')).toBeTruthy();
  });

  it('waits while a payment of this wallet is being made, before the passkey and after it', async () => {
    let answers = (_yes: boolean): void => undefined;
    const { old, fresh, id } = await both(
      [],
      asksWith(
        () =>
          new Promise((resolve) => {
            answers = resolve;
          })
      )
    );
    toTheNumbers(old, fresh);
    const payment = { recipientBech32: 'mn_addr1', stars: 5n };
    const made: { over: () => void }[] = [];
    const begins = (): void => {
      act(() => {
        made.push(beingMade(id, payment));
      });
    };
    const ends = (): void => {
      act(() => {
        made.pop()?.over();
      });
    };
    begins();
    /* RED WHEN: the wallet goes without a payment that is leaving, and the new device lets it be made again. */
    expect(old.getByText(SEND)).toHaveProperty('disabled', true);
    expect(old.getByText(/A payment is being made\. Wait until it has ended/)).toBeTruthy();
    ends();
    theirs.store = store;
    fireEvent.click(old.getByText(SEND));
    begins();
    await act(async () => {
      answers(true);
      await new Promise((settled) => setTimeout(settled, 50));
    });
    /* RED WHEN: a payment confirmed while the passkey was asked for is not among the records that go. */
    expect(old.queryByTestId('offer-sealed')).toBeNull();
    expect(old.getByRole('alert').textContent).toMatch(/A payment is being made/u);
    expect(seals.mock.calls.length).toBe(0);
    ends();
  });

  it('says what stays on the old device before it and after it, and nothing where nothing does', async () => {
    const lastDay = Date.now() + 5 * 86_400_000;
    const deposits = ['a', 'b'].map((sub) => ({ kind: VaultMoneyKinds.deposit, sub: [sub], value: 1, until: lastDay }));
    const secretKept = { kind: PayrollKinds.vaultSecret, sub: ['a'], value: 1 };
    const secret = newSecret();
    const its = await theirBrowser(secret, [
      ...deposits,
      secretKept,
      { kind: PayrollKinds.headers, sub: ['h'], value: 1 }
    ]);
    theirs.store = its;
    const { old, fresh } = bothDevices(secret);
    toTheNumbers(old, fresh);
    const says =
      /2 deposits are still being followed on this device, until .*Keep it until then\..*A new secret for a vault is only here\..*Records of your companies\./u;
    await waitFor(() => expect(page(old)).toMatch(says));
    fireEvent.click(old.getByText(SEND));
    await old.findByTestId('offer-sealed');
    /* RED WHEN: a person clears the only device that knows of a deposit, and was told once, two screens ago. */
    await waitFor(() => expect(page(old)).toMatch(says));
    expect(page(old)).toContain('Do not send money from this device until the new one has opened the wallet.');
    expect(page(old)).toContain('This page closes after 5 minutes without a touch.');
    fireEvent.click(old.getByText('The new device has them all'));
    expect(old.getByText('Now finish on the new device.')).toBeTruthy();
    expect(page(old)).toContain('Do not clear this device yet.');
    /* RED WHEN: a page that has not looked yet reads as one that found nothing. */
    expect(page(old)).toContain('Looking at what stays on this device');
    await waitFor(() => expect(page(old)).toMatch(says));
    cleanup();
    theirs.store = await theirBrowser(newSecret());
    const plain = await both();
    toTheNumbers(plain.old, plain.fresh);
    await sends(plain.old, store);
    expect(page(plain.old)).not.toContain('Some things stay on this device.');
  });

  it('says when a payment left in another tab after the codes were made, until they are made again', async () => {
    const secret = newSecret();
    const { tab, its } = await theirBrowserAndTabs(secret, [
      { kind: WalletKinds.sends, sub: ['old'], value: aSend('old'), until: Date.now() + 60_000 }
    ]);
    const elsewhere = tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });
    await elsewhere.openRoot(walletIdOf(secret));
    theirs.store = its;
    const { old, fresh } = bothDevices(secret);
    toTheNumbers(old, fresh);
    expect(page(old)).toContain('If a payment is being made in another tab, wait until it has ended.');
    fireEvent.click(old.getByText(SEND));
    const first = (await old.findByTestId('offer-sealed')).textContent;
    const TOLD = 'A payment left this device after the codes were made.';
    expect(page(old)).not.toContain(TOLD);
    const row = { kind: WalletKinds.sends, sub: ['new'], value: aSend('new'), until: Date.now() + 60_000 };
    await elsewhere.of(walletIdOf(secret)).change([row], () => ({ put: [row], answer: undefined }));
    /* RED WHEN: a payment that no device but this one knows of is made again on the new one, and nobody was told. */
    await waitFor(() => expect(page(old)).toContain(TOLD));
    fireEvent.click(old.getByText('Make the codes again'));
    await waitFor(() => expect(old.getByTestId('offer-sealed').textContent).not.toBe(first));
    expect(page(old)).not.toContain(TOLD);
    const second = { ...row, sub: ['newer'], value: { ...aSend('newer'), outcome: { name: 'sent', at: 5 } } };
    fireEvent.click(old.getByText('The new device has them all'));
    await elsewhere.of(walletIdOf(secret)).change([second], () => ({ put: [second], answer: undefined }));
    await waitFor(() => expect(page(old)).toContain(TOLD));
    expect(old.queryByText('Make the codes again')).toBeNull();
    /* RED WHEN: the first codes were opened over there all the same, and the last page forgets the payment they lack. */
    expect(page(old)).toContain('If the new device opened the first codes, it does not know of the payment');
    const fromAgain = seals.mock.calls.at(-1);
    expect(seals.mock.calls.length).toBe(2);
    expect(fromAgain?.[0] === seals.mock.calls[0]?.[0]).toBe(true);
  });

  it('that is too long for the codes and has no details to leave says nothing of details', async () => {
    const accounts = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`${i}`, toBase64Url(crypto.getRandomValues(new Uint8Array(60)))])
    );
    const { old, fresh, now } = await both([{ kind: WalletKinds.names, value: { wallet: 'Company', accounts } }]);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: a person looks for details that never were. */
    expect(fresh.queryByText('Your details did not come.')).toBeNull();
    expect(page(old)).not.toContain('Your details are too long');
  });

  it('leaves out only the details where they are too long for the codes, and both devices say so', async () => {
    const held = Array.from({ length: 60 }, (_, i) => ({
      id: `${i}`,
      says: { of: 'value', value: toBase64Url(crypto.getRandomValues(new Uint8Array(60))) },
      asserted: { by: 'self', formerly: null }
    }));
    const profile = { schema: 'midnight-identity/profile/v1', held, grants: [], updatedAt: 1 };
    const { old, fresh, now, id } = await both([
      { kind: WalletKinds.profile, value: profile },
      { kind: WalletKinds.names, value: { wallet: 'Company', accounts: {} } }
    ]);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(page(old)).toContain('Your details are too long for codes. Save them to a file');
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    expect(fresh.getByText('Your details did not come.')).toBeTruthy();
    expect([walletNameOf(id), await rowKept(id, WalletKinds.profile)]).toEqual(['Company', undefined]);
  });
});

describe('the wallet on the new device', () => {
  const PROFILE = {
    schema: 'midnight-identity/profile/v1',
    held: [{ id: 'a', says: { of: 'value', value: 'Priya' }, asserted: { by: 'self', formerly: null } }],
    grants: [],
    updatedAt: 1
  };
  const mark = (counter: number) => ({ person: 'p', counter, digest: 'd'.repeat(64) });

  it('is the same wallet with its names, details, marks and ways back, and leaves nothing of the pairing behind', async () => {
    const ttlAt = Date.now() + 30 * 60_000;
    const draft = {
      identifiers: ['tx-1'],
      kind: 'shielded',
      parts: [0],
      recipientBech32: `mn_addr_preprod1${'q'.repeat(40)}`,
      stars: 250_000_000n
    } as const;
    const send = recordOf({ ...draft, feeSpecks: 1n, ttlAt, feeSpent: [], fromBlock: '5' }, 0);
    const { secret, id, old, fresh, now } = await both([
      { kind: WalletKinds.names, value: { wallet: 'Company', accounts: { 1: 'Rent', 2: 'Tax' } } },
      { kind: WalletKinds.profile, value: PROFILE },
      { kind: WalletKinds.words, value: { at: 5 } },
      { kind: WalletKinds.marks, sub: ['p'], value: mark(7) },
      { kind: WalletKinds.sends, sub: [send.key], value: send, until: ttlAt }
    ]);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(seals.mock.calls.length).toBe(1);
    expect(fresh.getByText(/Leave it empty to keep “Company”\./)).toBeTruthy();
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    expect(sameBytes(await secretOf(id), secret)).toBe(true);
    expect(passkeysOf(id)).toEqual(['made-1']);
    await walletStore().openRoot(id);
    /* RED WHEN: a person types their details on every device again. */
    expect(await rowKept(id, WalletKinds.profile)).toEqual(PROFILE);
    expect(namesOf(id)).toMatchObject({ wallet: 'Company', accounts: { 1: 'Rent', 2: 'Tax' } });
    /* RED WHEN: a new device takes an old copy of the saved keys for the newest. */
    const [kept] = await walletStore()
      .of(id)
      .read([{ kind: WalletKinds.marks, sub: ['p'] }]);
    expect(kept).toMatchObject([{ whole: true, value: mark(7) }]);
    /* RED WHEN: a payment on its way can be made again here. */
    await expect(sendRecordsFor(secret, 0).atThePress(draft)).rejects.toMatchObject({ code: 'on-its-way' });
    expect(canComeBack(waysBackOf(id))).toBe('yes');
    const says = document.body.textContent;
    expect(says).toContain('Your wallet is on this device.');
    expect(says).toContain('Your namesThis wallet and 2 subwallets');
    expect(says).toContain('Your details1 detail, and who you shared with');
    expect(says).toContain('24 words, checked on');
    expect(says).toMatch(
      /1 payment to check before you send again\.250 tNIGHT to mn_addr_preprod1.*Do not send it again before/u
    );
    expect(says).toContain('Do not clear the old device yet.');
    /* RED WHEN: a pairing leaves anything of itself where a page can read it. */
    expect((await browser.factory.databases()).map(({ name }) => name).sort()).toEqual([
      'midnight-wallet',
      'midnight-wallet-cache'
    ]);
    expect([localStorage.length, sessionStorage.length, document.cookie, window.name]).toEqual([0, 0, '', '']);
  });

  it('brings a conversion that was tried and has not ended, so that the new device does not make it again', async () => {
    const open = aConversion('aa');
    const { id, old, fresh, now } = await both([rowOfConversion(open)]);
    toTheNumbers(old, fresh);
    /* RED WHEN: the old device does not say that conversions go with the wallet. */
    expect(page(old)).toContain('the payments and conversions you have on their way');
    await sendsItOver(old, fresh);
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    await walletStore().openRoot(id);
    /* RED WHEN: a conversion that may still land is not known of here, and is made a second time. */
    const [kept] = await walletStore()
      .of(id)
      .read([{ kind: WalletKinds.conversions, under: [] }]);
    expect(kept).toMatchObject([{ whole: true, value: open }]);
    expect(document.body.textContent).toContain('1 conversion had not ended.');
    expect(document.body.textContent).not.toContain('may be on its way.');
  });

  it('says when a conversion was sent after the codes were made', async () => {
    const secret = newSecret();
    const earlier = aConversion('aa');
    const { tab, its } = await theirBrowserAndTabs(secret, [rowOfConversion(earlier)]);
    const elsewhere = tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });
    await elsewhere.openRoot(walletIdOf(secret));
    theirs.store = its;
    const { old, fresh } = bothDevices(secret);
    toTheNumbers(old, fresh);
    fireEvent.click(old.getByText(SEND));
    await old.findByTestId('offer-sealed');
    const TOLD = 'A payment left this device after the codes were made.';
    expect(page(old)).not.toContain(TOLD);
    const row = rowOfConversion(aConversion('bb'));
    await elsewhere.of(walletIdOf(secret)).change([row], () => ({ put: [row], answer: undefined }));
    /* RED WHEN: a conversion that no device but this one knows of is made again on the new one, and nobody was told. */
    await waitFor(() => expect(page(old)).toContain(TOLD));
  });

  it('names a payment that came in a shape this version cannot read among what did not come', async () => {
    const odd = { outcome: { name: 'later-kind' }, understood: false };
    const { old, fresh, now } = await both([
      { kind: WalletKinds.sends, sub: ['odd'], value: odd, until: Date.now() + 60_000 }
    ]);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: a payment on its way that cannot be read here is passed over in silence. */
    expect(fresh.getByText('1 record did not come.')).toBeTruthy();
    expect(document.body.textContent).toContain('One may be a payment on its way. Wait an hour');
  });

  it('says to look first for a payment that can arrive no more, and never to wait for it', async () => {
    const past = aSend('past', Date.now() - 60 * 60_000);
    const { old, fresh, now } = await both([
      { kind: WalletKinds.sends, sub: ['past'], value: past, until: Date.now() + 60_000 }
    ]);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: a person is told to wait until a time that is gone, and not to look whether it arrived. */
    expect(document.body.textContent).toContain(en['came-with.sent-look']);
    expect(document.body.textContent).not.toContain('Do not send it again before');
  });

  it('comes also when its records cannot be read, and the page says so with what that may mean', async () => {
    const { id, old, fresh, now } = await both();
    const { sealKeys: seal } = await vi.importActual<typeof Identity>('midnight-identity');
    seals.mockImplementationOnce((offer, root, _bundle, at) => seal(offer, root, Uint8Array.of(1, 2, 3), at));
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    /* RED WHEN: a damaged record keeps a person from their money, or an empty list says that there was nothing. */
    expect(heldWallets().map((wallet) => wallet.id)).toEqual([id]);
    expect(fresh.getByText('Its records did not come.')).toBeTruthy();
    expect(document.body.textContent).toContain('One may be a payment on its way. Wait an hour');
    expect(fresh.queryByText('What came with it')).toBeNull();
  });

  it('is not here until it has a passkey, and asks for nothing of the pairing again', async () => {
    const { id, old, fresh, now } = await both();
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(authenticator.makes).not.toHaveBeenCalled();
    authenticator.makes.mockImplementationOnce(promptClosed);
    fireEvent.click(fresh.getByText(MAKE));
    /* RED WHEN: a cancelled prompt leaves a wallet here that nothing opens, or sends both devices back to the start. */
    expect(await fresh.findByText('Your passkey was not made. Nothing changed.')).toBeTruthy();
    expect(heldWallets()).toEqual([]);
    fireEvent.click(fresh.getByRole('button', { name: MAKE }));
    await reachesPhase(now, 'unlocked');
    expect(passkeysOf(id)).toEqual(['made-1']);
  });

  it('that this browser has no room for is kept once it has', async () => {
    const { old, fresh, now } = await both();
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    browser.fill('for-good');
    fireEvent.click(fresh.getByText(MAKE));
    expect(await fresh.findByText(/browser has no space left/)).toBeTruthy();
    expect(now().phase.name).toBe('welcome');
    browser.fill('freed');
    fireEvent.click(fresh.getByRole('button', { name: MAKE }));
    await reachesPhase(now, 'unlocked');
    expect(authenticator.makes).toHaveBeenCalledTimes(1);
  });

  it('is kept beside the one that was here, which still opens', async () => {
    const wasHere = newSecret();
    const wasHereId = await aWalletHere({ secret: wasHere, passkeys: [testPasskey('cred-old')] });
    const { secret, id, old, fresh, now } = await both();
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(fresh.getByText(/This browser already holds/)).toBeTruthy();
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    expect(heldWallets()).toHaveLength(2);
    expect(sameBytes(await secretOf(wasHereId), wasHere)).toBe(true);
    expect(sameBytes(await secretOf(id), secret)).toBe(true);
  });

  it('that is here already is named as itself, and keeps its passkeys, its records and its higher marks', async () => {
    const secret = newSecret();
    const id = await aWalletHere({ secret, passkeys: [testPasskey('cred-old')], name: 'Mine here' });
    await walletStore().openRoot(id);
    const higher = { kind: WalletKinds.marks, sub: ['p'], value: mark(9) };
    await walletStore()
      .of(id)
      .change([higher], () => ({ put: [higher], answer: undefined }));
    walletStore().closeRoot(id);
    store = await theirBrowser(secret, [
      { kind: WalletKinds.names, value: { wallet: 'Theirs', accounts: { 1: 'Rent' } } },
      { kind: WalletKinds.marks, sub: ['p'], value: mark(7) }
    ]);
    const { old, fresh, now } = bothDevices(secret);
    toTheNumbers(old, fresh);
    await sendsItOver(old, fresh);
    expect(fresh.getByText(/This wallet is already in this browser\./)).toBeTruthy();
    fireEvent.click(fresh.getByText(MAKE));
    await reachesPhase(now, 'unlocked');
    expect(passkeysOf(id)).toEqual(['cred-old', 'made-1']);
    expect(namesOf(id)).toMatchObject({ wallet: 'Mine here', accounts: { 1: 'Rent' } });
    const [kept] = await walletStore().of(id).read([higher]);
    /* RED WHEN: pairing again lowers a mark, so an older copy of the saved keys is taken. */
    expect(kept).toMatchObject([{ whole: true, value: mark(9) }]);
    expect(fresh.getByText(/This wallet was here already\./)).toBeTruthy();
  });
});

it('a device whose numbers were compared lets go after five minutes that nobody uses, before the wallet and after it', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  try {
    const { old, fresh, now } = await both();
    toTheNumbers(old, fresh);
    expect(fresh.getByText(/This page closes after 5 minutes without a touch\./u)).toBeTruthy();
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    /* RED WHEN: whoever comes to the device later opens the wallet with a passkey of their own. */
    expect(fresh.queryByLabelText(LAST)).toBeNull();
    expect(fresh.getByText(/Nobody touched this page for 5 minutes/u)).toBeTruthy();
    fireEvent.click(old.getByText('No, stop'));
    fireEvent.click(old.getByText('Start again'));
    toTheNumbers(old, fresh);
    theirs.store = store;
    fireEvent.click(old.getByText(SEND));
    await until(
      () => old.queryByTestId('offer-sealed') !== null,
      () => 'nothing was sealed'
    );
    theirs.store = null;
    carry(old, 'offer-sealed', fresh, LAST);
    await until(
      () => now().arriving !== null,
      () => 'the wallet did not come'
    );
    act(() => void vi.advanceTimersByTime(5 * 60_000));
    expect(now().arriving).toBeNull();
    expect(authenticator.makes).not.toHaveBeenCalled();
    expect(now().wallets).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it('the page that says how it ended stays once the wallet is open', async () => {
  window.location.hash = '#/add-device';
  const drawn = render(
    <SessionProvider>
      <App />
    </SessionProvider>
  );
  const fresh = within(drawn.container);
  const secret = newSecret();
  store = await theirBrowser(secret);
  const old = theOldDevice(secret);
  await fresh.findByText('Show my codes');
  toTheNumbers(old, fresh);
  await sendsItOver(old, fresh);
  fireEvent.click(fresh.getByText(MAKE));
  expect(await fresh.findByText('Your wallet is on this device.')).toBeTruthy();
  await waitFor(() => expect(screen.queryAllByText('Add another device.')).toHaveLength(0));
});

it('a wallet that locks in the middle of sending leaves nothing of the pairing for whoever opens it next', async () => {
  window.location.hash = '#/offer-device';
  const { now } = await anOpenSession({ screens: <App /> });
  const { code } = askToPair(Date.now());
  await screen.findByText('Add another device.');
  types(within(document.body), KEY, code);
  expect(screen.getByTestId('offer-commitment')).toBeTruthy();
  act(() => {
    now().lock();
  });
  await reachesPhase(now, 'locked');
  /* RED WHEN: a pairing begun by one person is there to be finished by the next. */
  expect(screen.queryByTestId('offer-commitment')).toBeNull();
  /* RED WHEN: the device that has the wallet is shown the page of the one that wants it. */
  expect(screen.getByRole('button', { name: 'Unlock with your passkey' })).toBeTruthy();
  expect(screen.queryByText('Show my codes')).toBeNull();
  await act(() => now().unlock());
  await reachesPhase(now, 'unlocked');
  /* RED WHEN: a person comes back to an empty first step and is not told that the other device waits for nothing. */
  expect(await screen.findByText('Your wallet was locked, so adding the device stopped.')).toBeTruthy();
  expect(screen.queryByTestId('offer-commitment')).toBeNull();
  fireEvent.click(screen.getByText('Start again'));
  expect(screen.getByText('Add another device.')).toBeTruthy();
});

describe('a pairing that is refused', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const passes = (ms: number): void => {
    act(() => void vi.advanceTimersByTime(ms));
  };
  const onlyTheClock = (): void => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  };

  it('takes its codes and its Yes away on both devices when its time is out, and offers what can be done', () => {
    onlyTheClock();
    const { old, fresh } = bothDevices(newSecret());
    toTheNumber(old, fresh);
    passes(PAIRING_TTL_MS - 1);
    expect([old.queryByText(SEND), fresh.queryByLabelText('The number on the other device')]).not.toContain(null);
    passes(1);
    /* RED WHEN: a person goes on pointing a camera at codes that nothing opens, or presses a Yes that can only fail. */
    for (const [device, back] of [
      [old, 'Back to your wallet'],
      [fresh, 'Back']
    ] as const) {
      expect(page(device)).toContain('This took too long, so it stopped.');
      expect(device.getByText(back).getAttribute('href')).toBe('#/');
      expect(device.queryByText('Previous')).toBeNull();
    }
    expect(old.queryByTestId('offer-digits')).toBeNull();
    expect(old.queryByText(SEND)).toBeNull();
    fireEvent.click(old.getByText('Start again'));
    expect(old.getByText('Add another device.')).toBeTruthy();
    fireEvent.click(fresh.getByText('Start again'));
    expect(fresh.getByText('Show my codes')).toBeTruthy();
  });

  it('is not stopped by the time for the numbers once they were said to match', async () => {
    onlyTheClock();
    const { old, fresh } = bothDevices(newSecret(), () => new Promise(() => undefined));
    toTheNumber(old, fresh);
    fireEvent.click(old.getByText(SEND));
    passes(PAIRING_TTL_MS);
    /* RED WHEN: a passkey that takes a while costs both devices all that they did. */
    expect(old.getByTestId('offer-digits')).toBeTruthy();
    passes(LAST_STEP_MS);
    expect(old.queryByTestId('offer-digits')).toBeNull();
    expect(page(old)).toContain('This took too long, so it stopped.');
  });

  it('says why in this wallet’s words, whatever the reason', () => {
    const { old, fresh } = bothDevices(newSecret());
    fireEvent.click(fresh.getByText('Show my codes'));
    types(old, KEY, 'AAAA');
    expect(old.getByRole('alert').textContent).toBe(
      'That is not the code this step needs. Read the one the other screen shows now.'
    );
    const why = Object.keys(en).filter((key) => key.startsWith('pair.why.'));
    /* RED WHEN: a refusal has no words of its own, and a person reads its name. */
    expect(why.sort()).toEqual([...new Set(Object.values(WHY_REFUSED))].sort());
  });
});

it('says after the codes are to be made again that none were, when the passkey is not used', async () => {
  const secret = newSecret();
  const { tab, its } = await theirBrowserAndTabs(secret);
  const elsewhere = tab({ kinds: PAYROLL_KINDS, cacheStores: Object.values(PAYROLL_CACHES) });
  await elsewhere.openRoot(walletIdOf(secret));
  theirs.store = its;
  const answer = vi
    .fn(() => Promise.resolve(true))
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false);
  const { old, fresh } = bothDevices(secret, asksWith(answer));
  toTheNumbers(old, fresh);
  fireEvent.click(old.getByText(SEND));
  await old.findByTestId('offer-sealed');
  const row = { kind: WalletKinds.sends, sub: ['new'], value: aSend('new'), until: Date.now() + 60_000 };
  await elsewhere.of(walletIdOf(secret)).change([row], () => ({ put: [row], answer: undefined }));
  const paying: { over?: () => void } = {};
  act(() => {
    paying.over = beingMade(walletIdOf(secret), { recipientBech32: 'mn_addr1', stars: 5n }).over;
  });
  /* RED WHEN: a button does nothing, and nobody says for how long. */
  expect(page(old)).toContain('A payment is being made. Wait until it has ended');
  act(() => paying.over?.());
  fireEvent.click(await old.findByText('Make the codes again'));
  /* RED WHEN: a person reads that nothing was sent, over codes that may have been read. */
  expect(await old.findByText('Your passkey was not used, so no new codes were made.')).toBeTruthy();
  expect(page(old)).not.toContain('nothing was sent');
  const later = Date.now() + LAST_STEP_MS;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  // The new device shares this page, and its idle clock takes the first touch.
  fireEvent.pointerDown(document.body);
  fireEvent.click(document.body);
  fireEvent.click(old.getByText('Make the codes again'));
  expect(await old.findByText('This took too long, so it stopped.')).toBeTruthy();
  /* RED WHEN: the codes go away, and with them the word that a payment must not be made again over there. */
  expect(page(old)).toContain('If the new device opened the first codes, it does not know of the payment');
});
