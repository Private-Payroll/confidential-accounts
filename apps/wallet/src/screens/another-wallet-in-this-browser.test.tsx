// @vitest-environment jsdom
/** Every wallet in this browser can answer an ask, whichever of them saved its details first. */
import { Buffer as PolyfillBuffer } from 'buffer/';
import { identityFromSecret, newSecret } from 'midnight-identity/keys/derivation';
import { GIVEN_NAME, REGISTRY } from 'midnight-identity/profile/attributes';
import type { ChannelWindow } from 'midnight-identity/profile/channel';
import { emptyProfile, selfAssert } from 'midnight-identity/profile/model';
import { parseAsk } from 'midnight-identity/profile/request';
import { loadProfile } from 'midnight-identity/profile/store';
import { StorageError, WalletKinds } from 'midnight-identity/store';
import type { TestBrowser } from 'midnight-identity/store/browser-store.test-support';
import { accountAddressFrom, companyLabelFrom } from 'vaults-core/testing/branded-ids.js';
import { walletStore } from 'vaults-web-shared/the-wallets-store.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openWallet } from '../accounts/wallets-held.js';
import { approveBeforeThePasskey } from '../framing.js';
import { rememberSignIn, walletSignedInTo, whyNotThisWallet } from '../lib/signed-in-here.js';
import { messageFrom } from '../testing/a-message.js';
import { found } from '../testing/found.js';
import { aLineKeptFor, aRefusedSave, detailsOf, keepDetails } from '../testing/open-wallet.js';
import { cleanup, fireEvent, render, screen } from '../testing/render.js';
import { afterTheAnswer, settled, watchedOpener } from '../testing/settled-channel.js';
import { aFreshBrowser, allKept, aWalletHere, rowKept, rowPut } from '../testing/wallets-here.js';
import { Approve } from './approve.js';
import type { LabelReader } from './company-on-chain.js';
import { ProfileScreen } from './profile.js';

(globalThis as { Buffer?: unknown }).Buffer = PolyfillBuffer;

const NOW = 1_755_000_000_000;
const ORIGIN = 'https://payroll-a.example';
vi.stubEnv('VITE_APP_ORIGIN', ORIGIN);
/* The company's label, and the account that carries it on the chain. */
const COMPANY = companyLabelFrom('co_1f2e3d4c5b6a79880a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071');
const ACCOUNT = accountAddressFrom('dbe119a304f8e7ea882353435c1d536cf2faf4298236a9aae77670e750af65c8');
/* The chain, as this wallet reads it: the account carries the company's label. */
const carries: LabelReader = async () => ({ of: 'carries', label: COMPANY });

let browser: TestBrowser;
beforeEach(async () => {
  cleanup();
  browser = await aFreshBrowser();
});
afterEach(() => cleanup());

const founder = () => selfAssert(emptyProfile(NOW), REGISTRY, GIVEN_NAME, 'Founder', 'legal', NOW);

/** Two wallets held here, and the FIRST has saved its details. Returns both. */
async function twoWallets() {
  const first = newSecret();
  const second = newSecret();
  const firstId = await aWalletHere({ secret: first, passkeys: [] });
  const secondId = await aWalletHere({ secret: second, passkeys: [] });
  for (const id of [firstId, secondId]) await walletStore().openRoot(id);
  return {
    first: { id: firstId, secret: first, identity: identityFromSecret(first) },
    second: { id: secondId, secret: second, identity: identityFromSecret(second) }
  };
}

const ask = (kind: 'sign-in' | 'unlock') => ({
  schema: 'midnight-identity/disclosure-request/v1',
  kind,
  requester: { name: 'Payroll A', rdns: 'example.payroll-a' },
  purpose: 'We need to know it is you.',
  nonce: `n-${kind}`,
  expiresAt: NOW + 600_000,
  ...(kind === 'unlock' ? { company: COMPANY, account: ACCOUNT } : {})
});

type Wallet = Awaited<ReturnType<typeof twoWallets>>['first'];

/** Opens the approval screen for `wallet`, as the open wallet, with `kind` asked. */
async function showing(wallet: Wallet, kind: 'sign-in' | 'unlock') {
  cleanup();
  openWallet(wallet.id);
  const opener = watchedOpener();
  const handlers: ((event: MessageEvent) => void)[] = [];
  const view: ChannelWindow = {
    opener: opener as ChannelWindow['opener'],
    addEventListener: (_t, h) => {
      handlers.push(h);
    },
    removeEventListener: () => {
      /* torn down by cleanup */
    }
  };
  render(
    <Approve
      readLabel={carries}
      identity={wallet.identity}
      secret={wallet.secret}
      view={view}
      now={() => NOW}
      embedder={ORIGIN}
    />
  );
  for (const h of handlers) {
    h(messageFrom(opener, ORIGIN, ask(kind)));
  }
  await settled(20);
  return { opener };
}

/** The same, ready to be pressed. */
async function asked(wallet: Wallet, kind: 'sign-in' | 'unlock') {
  const { opener } = await showing(wallet, kind);
  expect(document.querySelector('[data-unopenable-why]'), 'the screen stopped on the stored details').toBeNull();
  const label = kind === 'sign-in' ? `Sign in to ${ORIGIN}` : `Give ${ORIGIN} the key`;
  return { opener, button: found(screen.getByText(label).closest('button')) };
}

/** Opens the approval screen for `wallet`, presses the button, and returns what crossed. */
async function answer(wallet: Wallet, kind: 'sign-in' | 'unlock') {
  const { opener, button } = await asked(wallet, kind);
  const written = aLineKeptFor(wallet.secret, ORIGIN);
  fireEvent.click(button);
  await afterTheAnswer(opener);
  await written();
  return opener.sent;
}

describe('a wallet that did not save the details already kept in this browser', () => {
  it("ANSWERS A SIGN-IN, records it under its own name, and leaves the first wallet's record as it was", async () => {
    const { first, second } = await twoWallets();
    await keepDetails(first.secret, founder());
    const firstsRecord = await rowKept(first.id, WalletKinds.profile);

    const sent = await answer(second, 'sign-in');
    expect(sent.length, 'an answer crossed').toBeGreaterThan(0);

    expect(await rowKept(first.id, WalletKinds.profile)).toEqual(firstsRecord);
    expect((await detailsOf(first.secret)).held.map((h) => h.says)).toEqual([{ of: 'value', value: 'Founder' }]);
    const { grants } = await detailsOf(second.secret);
    expect(grants.flatMap((g) => g.disclosures).length, 'the sign-in was written down').toBe(1);
  });

  it('ANSWERS AN UNLOCK, which is what opens a company', async () => {
    const { first, second } = await twoWallets();
    await keepDetails(first.secret, founder());
    const sent = await answer(second, 'unlock');
    expect(sent.length).toBeGreaterThan(0);
    const { releases } = await detailsOf(second.secret);
    expect((releases ?? []).length, 'the release was written down').toBe(1);
  });

  it('ON ITS PROFILE: shows its own details, with a form, and no warning', async () => {
    const { first, second } = await twoWallets();
    await keepDetails(first.secret, founder());
    render(<ProfileScreen secret={second.secret} />);
    await screen.findByText('My profile');
    await settled(20);
    expect(document.querySelector('[data-unopenable-why]')).toBeNull();
    expect(document.querySelector('[data-add]')).not.toBeNull();
  });
});

describe('a wallet whose OWN record will not open', () => {
  it('still gets the warning, and no form, and nothing is written', async () => {
    const { first } = await twoWallets();
    await keepDetails(first.secret, founder());
    await rowPut(first.id, WalletKinds.profile, 'damaged');
    render(<ProfileScreen secret={first.secret} />);
    await screen.findByText('Some saved details cannot be opened');
    expect(document.querySelector('[data-unopenable-why]')?.textContent).toContain('damaged');
    /* RED WHEN: a person whose details cannot be read is told nothing that ends it. */
    expect(document.querySelector('[data-start-details-afresh]')).not.toBeNull();
    expect(document.querySelector('[data-add]')).toBeNull();
    expect(await rowKept(first.id, WalletKinds.profile)).toBe('damaged');
  });

  it('is told the way on in the approval window too', async () => {
    const { first } = await twoWallets();
    await rowPut(first.id, WalletKinds.profile, 'damaged');
    render(<Approve identity={first.identity} secret={first.secret} now={() => NOW} embedder={ORIGIN} />);
    await screen.findByText('Nothing has been shared');
    expect(document.querySelector('[data-start-details-afresh]')).not.toBeNull();
  });
});

describe('details that cannot be read are started afresh', () => {
  const press = (which: string): void => {
    fireEvent.click(found(document.querySelector(which), which));
  };
  /** The first wallet with details that do not read, its profile on the screen. */
  async function unread() {
    const { first, second } = await twoWallets();
    await keepDetails(second.secret, founder());
    await rowPut(first.id, WalletKinds.profile, 'damaged');
    return { first, second };
  }

  it('only after one yes, given beside what is lost, and nothing else kept here is touched', async () => {
    const { first, second } = await unread();
    const seconds = await rowKept(second.id, WalletKinds.profile);
    const wallets = walletStore()
      .wallets()
      .map((w) => w.id);
    render(<ProfileScreen secret={first.secret} />);
    await screen.findByText('Some saved details cannot be opened');
    press('[data-start-details-afresh]');
    /* RED WHEN: the yes is asked without saying what goes, or that it does not come back. */
    expect(document.querySelector('[data-details-lost]')?.textContent).toMatch(
      /cannot be undone.*history of what you/u
    );
    press('[data-start-details-no]');
    await settled();
    /* RED WHEN: anything goes before the yes, or though the person said no. */
    expect(await rowKept(first.id, WalletKinds.profile)).toBe('damaged');
    press('[data-start-details-afresh]');
    press('[data-start-details-yes]');
    await screen.findByText('First name');
    expect(document.querySelector('[data-add]')).not.toBeNull();
    expect(await loadProfile(walletStore().of(first.id))).toEqual({ of: 'none' });
    /* RED WHEN: another wallet's details, or a wallet, go with them. */
    expect(await rowKept(second.id, WalletKinds.profile)).toEqual(seconds);
    expect(
      walletStore()
        .wallets()
        .map((w) => w.id)
    ).toEqual(wallets);
  });

  it('in the approval window, where an ask approved before the passkey then waits for a press', async () => {
    const { first } = await unread();
    approveBeforeThePasskey(parseAsk(ask('sign-in'), ORIGIN, NOW));
    const { opener } = await showing(first, 'sign-in');
    press('[data-start-details-afresh]');
    press('[data-start-details-yes]');
    await screen.findByText(`Sign in to ${ORIGIN}`);
    await settled(20);
    /* RED WHEN: a site is answered at once though the record that would have warned of another site was just deleted. */
    expect(opener.sent).toHaveLength(1);
    fireEvent.click(screen.getByText(`Sign in to ${ORIGIN}`));
    await afterTheAnswer(opener);
    expect((await detailsOf(first.secret)).grants.flatMap((g) => g.disclosures)).toHaveLength(1);
  });

  it('never where a newer wallet wrote them, nor where they could not be read for the moment', async () => {
    const { first } = await twoWallets();
    await keepDetails(first.secret, founder());
    const of = walletStore().of.bind(walletStore());
    const read = vi.spyOn(walletStore(), 'of');
    for (const code of ['newer', 'held-up', 'refused', 'full', 'gone'] as const) {
      read.mockImplementation((id) => ({
        ...of(id),
        read: () => Promise.reject(new StorageError(code, 'a test refuses'))
      }));
      render(<ProfileScreen secret={first.secret} />);
      await screen.findByText('Some saved details cannot be opened');
      /* RED WHEN: whole details are offered for deletion, because a newer wallet wrote them or a disk was busy. */
      expect(document.querySelector('[data-start-details-afresh]'), code).toBeNull();
      expect(document.querySelector('[data-unopenable-why]')?.textContent).not.toContain('damaged');
      cleanup();
    }
    read.mockRestore();
  });

  it('says so where they could not be, and offers it again', async () => {
    const { first } = await unread();
    render(<ProfileScreen secret={first.secret} />);
    await screen.findByText('Some saved details cannot be opened');
    press('[data-start-details-afresh]');
    const of = walletStore().of.bind(walletStore());
    const refusing = vi.spyOn(walletStore(), 'of').mockImplementation((id) => ({
      ...of(id),
      change: () => Promise.reject(new StorageError('held-up', 'a test refuses'))
    }));
    press('[data-start-details-yes]');
    await settled();
    refusing.mockRestore();
    /* RED WHEN: a person is let think that their details were started afresh when nothing was. */
    expect(document.querySelector('[data-details-not-started]')?.textContent).toContain('were not started afresh');
    expect(await rowKept(first.id, WalletKinds.profile)).toBe('damaged');
    expect(document.querySelector('[data-start-details-afresh]')).not.toBeNull();
  });
});

describe("a company's key is given only by the wallet that signed in to the page asking", () => {
  /* Each wallet gives a different key for one company, so the wrong one would seal a person's keys where the wallet
   * they signed in with cannot open them. */
  it('ANOTHER WALLET HERE IS NOT OFFERED THE KEY: the button is disabled with the reason, and a press sends nothing', async () => {
    const { first, second } = await twoWallets();
    await answer(first, 'sign-in');

    const { opener, button } = await asked(second, 'unlock');
    expect(button.disabled).toBe(true);
    expect(document.querySelector('[data-not-this-wallet]')?.textContent).toContain(
      `The last sign-in to ${ORIGIN} from this browser was answered by another of the wallets held here`
    );
    expect(
      document.querySelector('[data-not-this-wallet]')?.textContent,
      'no advice to sign out over unsaved work'
    ).toContain('signing out of it first drops anything it has not finished saving');
    const before = opener.sent.length;
    fireEvent.click(button);
    await settled(20);
    expect(opener.sent.length, 'nothing crossed').toBe(before);
    for (const m of opener.sent) expect(m.message).not.toHaveProperty('key');
    expect(await rowKept(second.id, WalletKinds.profile)).toBeUndefined();
  });

  it('the wallet that signed in is offered it, and signing in with the other moves it', async () => {
    const { first, second } = await twoWallets();
    await answer(first, 'sign-in');
    expect((await answer(first, 'unlock')).length).toBeGreaterThan(0);

    await answer(second, 'sign-in');
    const { button } = await asked(first, 'unlock');
    expect(button.disabled, 'the first wallet is no longer the one signed in').toBe(true);
    expect((await answer(second, 'unlock')).length).toBeGreaterThan(0);
  });

  it('the note says which wallet, never names the page in the clear, and one it cannot read refuses nothing', async () => {
    const { first, second } = await twoWallets();
    await rememberSignIn(ORIGIN, first.id);
    expect(walletSignedInTo(ORIGIN)).toBe(first.id);
    expect(whyNotThisWallet(ORIGIN, first.id)).toBeNull();
    expect(whyNotThisWallet(ORIGIN, second.id)).toMatch(/another of the wallets held here/);
    expect(whyNotThisWallet('https://elsewhere.example', second.id), 'another page is not refused').toBeNull();
    const keys = await browser.raw('midnight-wallet', 'records', 'readonly', (rows) => rows.getAllKeys());
    expect(JSON.stringify(keys) + (await allKept(browser))).not.toContain('payroll-a');
  });

  it('A SIGN-IN WHOSE NOTE CANNOT BE WRITTEN is still answered, and says what it could not note', async () => {
    const { first } = await twoWallets();
    const { opener, button } = await asked(first, 'sign-in');
    const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    browser.fill('for-good');
    const refused = aRefusedSave(first.id);
    fireEvent.click(button);
    await afterTheAnswer(opener);
    await refused();
    await settled(20);
    expect(document.body.textContent).toContain('could not note that it answered this sign-in');
    expect(said).toHaveBeenCalled();
    said.mockRestore();
  });
});
